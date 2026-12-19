// Server-side face-scan proof helpers (pure: no DB, no React, no I/O).
//
// Purpose: let the server independently re-check what the client face
// scan claims, instead of trusting the client's word. The client
// (client/src/facePose.ts, MediaPipe Face Landmarker, 478 landmarks,
// coordinates normalised 0..1 in the RAW front-camera frame) guides
// the user through closer -> left -> right -> up -> down and captures
// a photo + landmarks per step. These helpers re-measure the pose
// from the submitted landmarks with the SAME formulas and thresholds
// as the client, check the steps are one geometrically consistent
// face, bind each step to the server-issued challenge + photo hash,
// and check the step timing.
//
// Honest limits — read before wiring this into an endpoint:
// - This is NOT identity recognition. Geometry ratios only catch a
//   wildly different face / swapped subject mid-scan; two different
//   people with similar proportions can pass. The Admin photo review
//   remains the identity check.
// - Landmarks are client-supplied numbers. A determined attacker who
//   fabricates landmarks + photos can satisfy any pure-math check;
//   the challenge binding + timing only stop replay of an old scan
//   and casual photo reuse. Caller responsibilities: issue a fresh
//   single-use random challenge per scan, hash the actual received
//   photo bytes server-side for photoHash, stamp step receipt times
//   on the SERVER clock for validateStepTiming (client clocks skew
//   and lie), and expire the challenge after one submit attempt.
// - Thresholds mirror the client exactly so a movement the client
//   accepted is not rejected here for a different reason. If the
//   client thresholds in facePose.ts ever change, change these too.

import { createHash } from "node:crypto";

/** One MediaPipe landmark, normalised frame coordinates (0..1 nominal). */
export interface LandmarkPoint {
  x: number;
  y: number;
}

/**
 * Landmarks as submitted: either the full/sparse 478-point array
 * (index = MediaPipe index, holes allowed) or a sparse record keyed
 * by MediaPipe index containing at least KEY_LANDMARK_INDICES.
 * bboxH is measured over the points actually provided, so the subset
 * must include forehead (10) and chin (152) — the face's vertical
 * extremes — for bboxH to mean the same thing as on the client.
 */
export type LandmarkInput =
  | readonly (LandmarkPoint | null | undefined)[]
  | Readonly<Record<number, LandmarkPoint | null | undefined>>
  | null
  | undefined;

/** Guided scan steps, in order. Same ids/order as the client. */
export type FaceDirection = "closer" | "left" | "right" | "up" | "down";

export const FACE_STEP_ORDER: readonly FaceDirection[] = [
  "closer",
  "left",
  "right",
  "up",
  "down",
] as const;

/** Pose measured from one frame. Field meanings match client FacePose. */
export interface FacePose {
  /** Nose offset from eye midpoint, in eye-distance units. Positive = user's LEFT turn, negative = right (raw front-camera frame). */
  yaw: number;
  /** Nose position along forehead(0)-to-chin(1) axis. Falls = looking up, rises = looking down. */
  pitchT: number;
  /** Face bounding-box height over provided points, normalised frame height. */
  bboxH: number;
  /** Distance between eye centres, normalised frame width. */
  eyeDist: number;
}

/** Per-user neutral pose the direction steps are measured against. */
export type PoseBaseline = FacePose;

// ---------------------------------------------------------------------------
// MediaPipe Face Landmarker indices used (478-point mesh, all < 478).
// Pose indices are the client's; geometry indices are the extra points
// the client must include in its submission for geometrySignature().
//   1 nose tip            10 forehead top      152 chin bottom
//   33 / 133 one eye outer/inner corners
//   263 / 362 other eye outer/inner corners
//   61 / 291 mouth corners
//   234 / 454 cheek / face-oval widest points
//   172 / 397 jaw corners (lower face oval)
// ---------------------------------------------------------------------------
export const LANDMARK_INDICES = {
  noseTip: 1,
  forehead: 10,
  chin: 152,
  leftEyeOuter: 33,
  leftEyeInner: 133,
  rightEyeOuter: 263,
  rightEyeInner: 362,
  mouthLeft: 61,
  mouthRight: 291,
  cheekLeft: 234,
  cheekRight: 454,
  jawLeft: 172,
  jawRight: 397,
} as const;

/** Every index the client should submit per step, ascending. */
export const KEY_LANDMARK_INDICES: readonly number[] = [
  LANDMARK_INDICES.noseTip,
  LANDMARK_INDICES.forehead,
  LANDMARK_INDICES.leftEyeOuter,
  LANDMARK_INDICES.mouthLeft,
  LANDMARK_INDICES.leftEyeInner,
  LANDMARK_INDICES.chin,
  LANDMARK_INDICES.jawLeft,
  LANDMARK_INDICES.cheekLeft,
  LANDMARK_INDICES.rightEyeOuter,
  LANDMARK_INDICES.mouthRight,
  LANDMARK_INDICES.rightEyeInner,
  LANDMARK_INDICES.jawRight,
  LANDMARK_INDICES.cheekRight,
] as const;

/** Highest valid MediaPipe index (478 landmarks: 0..477). */
export const MAX_LANDMARK_INDEX = 477;

// Thresholds — identical values to client/src/facePose.ts.
/** Turn counts when nose moved this far (eye-distance units) from baseline. */
export const YAW_THRESHOLD = 0.18;
/** Tilt counts when nose moved this far along forehead-chin axis from baseline. */
export const PITCH_THRESHOLD = 0.08;
/** "Closer" counts when face box is this much taller than baseline... */
export const CLOSER_RELATIVE = 1.2;
/** ...and at least this tall in frame. */
export const CLOSER_MIN_BBOX_H = 0.38;
/** A face already this tall counts as close enough on its own. */
export const CLOSER_ALREADY = 0.55;
/** Below this face height a turn/tilt cannot be judged reliably. */
export const MIN_BBOX_H_FOR_TURNS = 0.25;

// Plausibility ranges for submitted coordinates. MediaPipe points can
// sit slightly outside the frame when the face is close, hence the
// -0.2..1.2 allowance; anything beyond that is not a camera frame.
export const COORD_MIN = -0.2;
export const COORD_MAX = 1.2;
/** Eye-centre distance: below = no real face / degenerate points; above = face wider than any real framing. */
export const MIN_EYE_DIST = 0.03;
export const MAX_EYE_DIST = 0.7;
/** Bounding-box height over provided points. */
export const MIN_BBOX_H = 0.1;
export const MAX_BBOX_H = 1.2;
/** Forehead-to-chin vertical span. */
export const MIN_FACE_H = 0.08;
export const MAX_FACE_H = 1.1;
/** |yaw| beyond this is a nose nowhere near the eyes, not a head turn. */
export const MAX_ABS_YAW = 1.5;
/** pitchT outside this puts the nose well past forehead or chin. */
export const MIN_PITCH_T = -0.25;
export const MAX_PITCH_T = 1.25;

function isFinitePoint(p: unknown): p is LandmarkPoint {
  if (typeof p !== "object" || p === null) return false;
  const { x, y } = p as { x?: unknown; y?: unknown };
  return (
    typeof x === "number" &&
    typeof y === "number" &&
    Number.isFinite(x) &&
    Number.isFinite(y)
  );
}

function pointAt(input: LandmarkInput, index: number): LandmarkPoint | null {
  if (!input) return null;
  const p = (input as Record<number, unknown>)[index];
  return isFinitePoint(p) ? p : null;
}

/**
 * All provided points with their indices, or null if the container
 * itself is malformed (index outside 0..477, array longer than the
 * 478-point mesh, or a provided point that is not finite numbers).
 * Holes / null entries in a sparse array are simply absent points.
 */
function providedPoints(
  input: LandmarkInput,
): { index: number; point: LandmarkPoint }[] | null {
  if (!input) return null;
  const out: { index: number; point: LandmarkPoint }[] = [];
  if (Array.isArray(input)) {
    if (input.length > MAX_LANDMARK_INDEX + 1) return null;
    for (let i = 0; i < input.length; i++) {
      const p: unknown = input[i];
      if (p === null || p === undefined) continue;
      if (!isFinitePoint(p)) return null;
      out.push({ index: i, point: p });
    }
    return out;
  }
  for (const [key, p] of Object.entries(input)) {
    if (p === null || p === undefined) continue;
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index > MAX_LANDMARK_INDEX) {
      return null;
    }
    if (!isFinitePoint(p)) return null;
    out.push({ index, point: p });
  }
  return out;
}

function mid(a: LandmarkPoint, b: LandmarkPoint): LandmarkPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function dist(a: LandmarkPoint, b: LandmarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Measures head pose from submitted landmarks with the client's exact
 * formulas: yaw = (nose.x - eyeMid.x) / eyeDist (positive = left
 * turn), pitchT = (nose.y - forehead.y) / (chin.y - forehead.y)
 * (falls = up, rises = down), bboxH = max-min y over provided
 * points, eyeDist = distance between eye centres.
 *
 * Returns null for missing key points or anything implausible as a
 * camera frame: coordinates outside -0.2..1.2, eyeDist / bboxH /
 * face height outside the exported ranges, forehead not above chin,
 * or eyes/nose vertically far outside the forehead-chin span. A null
 * must be treated as a failed step, never as "skip the check".
 */
export function measurePoseFromLandmarks(input: LandmarkInput): FacePose | null {
  const provided = providedPoints(input);
  if (!provided || provided.length === 0) return null;
  for (const { point } of provided) {
    if (
      point.x < COORD_MIN ||
      point.x > COORD_MAX ||
      point.y < COORD_MIN ||
      point.y > COORD_MAX
    ) {
      return null;
    }
  }

  const nose = pointAt(input, LANDMARK_INDICES.noseTip);
  const forehead = pointAt(input, LANDMARK_INDICES.forehead);
  const chin = pointAt(input, LANDMARK_INDICES.chin);
  const leftEyeOuter = pointAt(input, LANDMARK_INDICES.leftEyeOuter);
  const leftEyeInner = pointAt(input, LANDMARK_INDICES.leftEyeInner);
  const rightEyeOuter = pointAt(input, LANDMARK_INDICES.rightEyeOuter);
  const rightEyeInner = pointAt(input, LANDMARK_INDICES.rightEyeInner);
  if (
    !nose ||
    !forehead ||
    !chin ||
    !leftEyeOuter ||
    !leftEyeInner ||
    !rightEyeOuter ||
    !rightEyeInner
  ) {
    return null;
  }

  const leftEye = mid(leftEyeOuter, leftEyeInner);
  const rightEye = mid(rightEyeOuter, rightEyeInner);
  const eyeMid = mid(leftEye, rightEye);
  const eyeDist = dist(leftEye, rightEye);
  if (eyeDist < MIN_EYE_DIST || eyeDist > MAX_EYE_DIST) return null;

  // Each eye must have real width, loosely proportioned to eyeDist
  // (real ratio ~0.5; a turned head foreshortens the far eye, so the
  // floor is generous — this only rejects degenerate/collapsed eyes).
  for (const eyeWidth of [
    dist(leftEyeOuter, leftEyeInner),
    dist(rightEyeOuter, rightEyeInner),
  ]) {
    const ratio = eyeWidth / eyeDist;
    if (ratio < 0.08 || ratio > 1.1) return null;
  }

  const faceH = chin.y - forehead.y;
  if (faceH < MIN_FACE_H || faceH > MAX_FACE_H) return null;

  // Eyes and nose sit between forehead and chin in any real pose;
  // allow a quarter face-height of slack for strong tilts.
  const slack = 0.25 * faceH;
  for (const p of [eyeMid, nose]) {
    if (p.y < forehead.y - slack || p.y > chin.y + slack) return null;
  }

  let minY = Infinity;
  let maxY = -Infinity;
  for (const { point } of provided) {
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  const bboxH = maxY - minY;
  if (bboxH < MIN_BBOX_H || bboxH > MAX_BBOX_H) return null;

  const yaw = (nose.x - eyeMid.x) / eyeDist;
  if (Math.abs(yaw) > MAX_ABS_YAW) return null;
  const pitchT = (nose.y - forehead.y) / faceH;
  if (pitchT < MIN_PITCH_T || pitchT > MAX_PITCH_T) return null;

  return { yaw, pitchT, bboxH, eyeDist };
}

function isUsablePose(p: FacePose | null | undefined): p is FacePose {
  return (
    !!p &&
    Number.isFinite(p.yaw) &&
    Number.isFinite(p.pitchT) &&
    Number.isFinite(p.bboxH) &&
    Number.isFinite(p.eyeDist) &&
    p.bboxH > 0 &&
    p.eyeDist > 0
  );
}

/**
 * True when `pose` really performs `direction` relative to the
 * per-user `baseline`, using the client's thresholds: left =
 * yaw >= baseline.yaw + 0.18, right = yaw <= baseline.yaw - 0.18,
 * up = pitchT <= baseline.pitchT - 0.08, down = pitchT >=
 * baseline.pitchT + 0.08, closer = bboxH already >= 0.55 or
 * (>= baseline.bboxH * 1.2 and >= 0.38). Direction steps also need
 * bboxH >= 0.25 so a tiny distant face cannot pass a turn. Missing
 * or non-finite pose/baseline never passes. Like the client, the
 * other axis is not policed: a left turn with some tilt still counts
 * as left, matching what the user was shown on screen.
 */
export function validateDirectionPose(
  direction: FaceDirection,
  pose: FacePose | null | undefined,
  baseline: PoseBaseline | null | undefined,
): boolean {
  if (!isUsablePose(pose) || !isUsablePose(baseline)) return false;
  // #111: baseline (closer) qareeb-neutral hona chahiye — pehle
  // baseline yaw -1 rakh kar "left" asal mein right-turn par bhi
  // pass ho jata tha. Direction ka absolute rukh bhi sahi ho.
  if (Math.abs(baseline.yaw) > 0.4) return false;
  if (baseline.pitchT < 0.3 || baseline.pitchT > 0.7) return false;
  if (direction === "left" && pose.yaw < 0.1) return false;
  if (direction === "right" && pose.yaw > -0.1) return false;
  switch (direction) {
    case "closer":
      if (pose.bboxH >= CLOSER_ALREADY) return true;
      return (
        pose.bboxH >= baseline.bboxH * CLOSER_RELATIVE &&
        pose.bboxH >= CLOSER_MIN_BBOX_H
      );
    case "left":
      return (
        pose.bboxH >= MIN_BBOX_H_FOR_TURNS &&
        pose.yaw >= baseline.yaw + YAW_THRESHOLD
      );
    case "right":
      return (
        pose.bboxH >= MIN_BBOX_H_FOR_TURNS &&
        pose.yaw <= baseline.yaw - YAW_THRESHOLD
      );
    case "up":
      return (
        pose.bboxH >= MIN_BBOX_H_FOR_TURNS &&
        pose.pitchT <= baseline.pitchT - PITCH_THRESHOLD
      );
    case "down":
      return (
        pose.bboxH >= MIN_BBOX_H_FOR_TURNS &&
        pose.pitchT >= baseline.pitchT + PITCH_THRESHOLD
      );
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Geometry signature: translation- and scale-invariant ratios of face
// proportions. Distances are Euclidean, so head roll mostly cancels.
// Horizontal/horizontal ratios (mouth/eyeDist, cheek/eyeDist, ...)
// also mostly cancel yaw foreshortening because numerator and
// denominator shrink together; eyeDist/faceH mixes axes, so pitch/yaw
// move it more and its tolerance is wider. A nose-to-chin/faceH ratio
// is deliberately NOT used: the up/down steps move the nose along
// the forehead-chin axis by design (pitchT must swing at least
// +/-0.08, usually more), so that ratio swings with pose and would
// fail real users who tilt generously. eyeToChin/faceH is used
// instead — both spans compress together under pitch, so it stays
// put while still describing face proportions. This checks the SAME face stayed in front of the camera for
// every step (no mid-scan swap to another person/photo with very
// different proportions) — it does not identify who the person is.
// ---------------------------------------------------------------------------
export interface GeometrySignature {
  /** Eye-centre distance / forehead-chin distance. */
  eyeDistToFaceH: number;
  /** Mouth-corner distance / eyeDist. */
  mouthWidthToEyeDist: number;
  /** Cheek-to-cheek distance / eyeDist. */
  cheekWidthToEyeDist: number;
  /** Jaw-corner distance / eyeDist. */
  jawWidthToEyeDist: number;
  /** Eye-centre-midpoint-to-chin distance / forehead-chin distance. */
  eyeToChinToFaceH: number;
  /** Mouth width / cheek width. */
  mouthWidthToCheekWidth: number;
  /** Mean eye width / eyeDist. */
  eyeWidthToEyeDist: number;
}

/**
 * Max allowed pairwise relative difference per ratio across the steps
 * of one scan (|a-b| / mean(a,b)). Sized above the pose effect of a
 * deliberate turn/tilt at the client thresholds — a ~30° turn
 * foreshortens horizontal distances by roughly 10-20%, cheek
 * silhouette width shrinks less than eyeDist so cheek/eyeDist rises,
 * and pitch compresses vertical spans — and below the spread of a
 * wildly different face (e.g. mouth half again as wide). These are
 * deliberately pose-tolerant, not identity-grade; calibrate against
 * real device captures before ever tightening them, or real users
 * will fail their own scan.
 */
export const GEOMETRY_TOLERANCES: Readonly<Record<keyof GeometrySignature, number>> = {
  eyeDistToFaceH: 0.4,
  mouthWidthToEyeDist: 0.3,
  cheekWidthToEyeDist: 0.35,
  jawWidthToEyeDist: 0.35,
  eyeToChinToFaceH: 0.25,
  mouthWidthToCheekWidth: 0.3,
  eyeWidthToEyeDist: 0.4,
};

const GEOMETRY_FIELDS = Object.keys(GEOMETRY_TOLERANCES) as (keyof GeometrySignature)[];

/**
 * Geometry signature for one step's landmarks, or null when the pose
 * itself is implausible, a geometry point (mouth/cheek/jaw) is
 * missing, or the proportions are not face-like (mouth wider than
 * cheeks, jaw much wider than cheeks, any ratio outside 0.05..4.5).
 */
export function geometrySignature(input: LandmarkInput): GeometrySignature | null {
  const pose = measurePoseFromLandmarks(input);
  if (!pose) return null;
  const forehead = pointAt(input, LANDMARK_INDICES.forehead)!;
  const chin = pointAt(input, LANDMARK_INDICES.chin)!;
  const mouthLeft = pointAt(input, LANDMARK_INDICES.mouthLeft);
  const mouthRight = pointAt(input, LANDMARK_INDICES.mouthRight);
  const cheekLeft = pointAt(input, LANDMARK_INDICES.cheekLeft);
  const cheekRight = pointAt(input, LANDMARK_INDICES.cheekRight);
  const jawLeft = pointAt(input, LANDMARK_INDICES.jawLeft);
  const jawRight = pointAt(input, LANDMARK_INDICES.jawRight);
  if (!mouthLeft || !mouthRight || !cheekLeft || !cheekRight || !jawLeft || !jawRight) {
    return null;
  }

  const faceH = dist(forehead, chin);
  const mouthWidth = dist(mouthLeft, mouthRight);
  const cheekWidth = dist(cheekLeft, cheekRight);
  const jawWidth = dist(jawLeft, jawRight);
  const eyeWidth =
    (dist(
      pointAt(input, LANDMARK_INDICES.leftEyeOuter)!,
      pointAt(input, LANDMARK_INDICES.leftEyeInner)!,
    ) +
      dist(
        pointAt(input, LANDMARK_INDICES.rightEyeOuter)!,
        pointAt(input, LANDMARK_INDICES.rightEyeInner)!,
      )) /
    2;

  if (faceH <= 0 || cheekWidth <= 0) return null;
  // #111 anatomical tartib: maathe < aankhen < naak < munh <
  // thuddi (y), aur baayein-daayein x tartib. Nakli numbers jo
  // sirf distances theek rakhen lekin chehra ulta bana den, rukte
  // hain. Slack asal tilt/roll ke liye hai.
  const eyeMidY =
    (pointAt(input, LANDMARK_INDICES.leftEyeOuter)!.y +
      pointAt(input, LANDMARK_INDICES.rightEyeOuter)!.y) / 2;
  const nose = pointAt(input, LANDMARK_INDICES.noseTip)!;
  const mouthMidY = (mouthLeft.y + mouthRight.y) / 2;
  const slackY = 0.08 * faceH;
  if (
    forehead.y > eyeMidY + slackY ||
    eyeMidY > nose.y + slackY ||
    nose.y > mouthMidY + slackY ||
    mouthMidY > chin.y + slackY
  )
    return null;
  const xOrder = [
    cheekLeft.x,
    pointAt(input, LANDMARK_INDICES.leftEyeOuter)!.x,
    pointAt(input, LANDMARK_INDICES.leftEyeInner)!.x,
    pointAt(input, LANDMARK_INDICES.rightEyeInner)!.x,
    pointAt(input, LANDMARK_INDICES.rightEyeOuter)!.x,
    cheekRight.x,
  ];
  // X tartib ek hi rukh mein ho (mirror frame dono rukh de sakta
  // hai) — beech mein ulta-phulta nakli chehra rukta hai.
  const inc = xOrder.every((x, i) => i === 0 || x >= xOrder[i - 1]! - 0.02);
  const dec = xOrder.every((x, i) => i === 0 || x <= xOrder[i - 1]! + 0.02);
  if (!inc && !dec) return null;
  if (Math.abs(mouthLeft.x - mouthRight.x) < 0.01) return null;
  if (Math.abs(jawLeft.x - jawRight.x) < 0.01) return null;
  const cheekLo = Math.min(cheekLeft.x, cheekRight.x);
  const cheekHi = Math.max(cheekLeft.x, cheekRight.x);
  if (nose.x < cheekLo - 0.02 || nose.x > cheekHi + 0.02) return null;
  if (mouthWidth >= cheekWidth) return null;
  if (jawWidth > cheekWidth * 1.1) return null;

  const signature: GeometrySignature = {
    eyeDistToFaceH: pose.eyeDist / faceH,
    mouthWidthToEyeDist: mouthWidth / pose.eyeDist,
    cheekWidthToEyeDist: cheekWidth / pose.eyeDist,
    jawWidthToEyeDist: jawWidth / pose.eyeDist,
    eyeToChinToFaceH:
      dist(
        mid(
          mid(
            pointAt(input, LANDMARK_INDICES.leftEyeOuter)!,
            pointAt(input, LANDMARK_INDICES.leftEyeInner)!,
          ),
          mid(
            pointAt(input, LANDMARK_INDICES.rightEyeOuter)!,
            pointAt(input, LANDMARK_INDICES.rightEyeInner)!,
          ),
        ),
        chin,
      ) / faceH,
    mouthWidthToCheekWidth: mouthWidth / cheekWidth,
    eyeWidthToEyeDist: eyeWidth / pose.eyeDist,
  };
  for (const field of GEOMETRY_FIELDS) {
    const v = signature[field];
    if (!Number.isFinite(v) || v < 0.05 || v > 4.5) return null;
  }
  return signature;
}

/**
 * True when every signature could be the same face held through the
 * scan's turns/tilts: at least two signatures, none missing/invalid,
 * and every ratio's max pairwise relative difference within
 * GEOMETRY_TOLERANCES. One swapped step with wildly different
 * proportions fails the whole set. Fewer than two signatures cannot
 * establish consistency and return false.
 */
export function sameFaceGeometry(
  signatures: readonly (GeometrySignature | null | undefined)[],
): boolean {
  if (!signatures || signatures.length < 2) return false;
  const sigs: GeometrySignature[] = [];
  for (const s of signatures) {
    if (!s) return false;
    for (const field of GEOMETRY_FIELDS) {
      const v = s[field];
      if (!Number.isFinite(v) || v <= 0) return false;
    }
    sigs.push(s);
  }
  for (const field of GEOMETRY_FIELDS) {
    const tolerance = GEOMETRY_TOLERANCES[field];
    for (let i = 0; i < sigs.length; i++) {
      for (let j = i + 1; j < sigs.length; j++) {
        const a = sigs[i]![field];
        const b = sigs[j]![field];
        const relativeDiff = Math.abs(a - b) / ((a + b) / 2);
        if (relativeDiff > tolerance) return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Hash binding. Each step's proof hash commits to the server-issued
// challenge, the direction, the photo hash and the quantized key
// landmarks; chaining previousHash through the steps in order makes
// the final hash commit to the whole sequence, so steps cannot be
// reordered, dropped or spliced from another scan without changing
// it. Quantization to 0.001 of frame size means float serialisation
// noise does not change the hash, while any real landmark change
// does. This is a commitment, not a fuzzy match: re-measuring the
// same photo must reproduce the same submitted landmarks to verify.
// ---------------------------------------------------------------------------

/** Landmark coordinates are quantized to this fraction of frame size before hashing. */
export const LANDMARK_QUANTUM = 0.001;

/**
 * Canonical string form of the key landmarks for hashing: indices in
 * ascending order, coordinates quantized to LANDMARK_QUANTUM, missing
 * or invalid points marked explicitly so their absence is committed
 * to as well. Deterministic regardless of record key order or
 * whether the input was an array or a record.
 */
export function landmarkHashInput(input: LandmarkInput): string {
  const parts: string[] = [];
  for (const index of KEY_LANDMARK_INDICES) {
    const p = pointAt(input, index);
    if (!p) {
      parts.push(`${index}:missing`);
    } else {
      const qx = Math.round(p.x / LANDMARK_QUANTUM);
      const qy = Math.round(p.y / LANDMARK_QUANTUM);
      parts.push(`${index}:${qx},${qy}`);
    }
  }
  return `lm:v1;${parts.join(";")}`;
}

/**
 * SHA-256 hex proof hash for one scan step, binding challenge +
 * direction + photoHash + quantized landmarks (+ previousHash when
 * chaining: pass the previous step's stepProofHash, in
 * FACE_STEP_ORDER, and store/compare the final one). Deterministic:
 * same inputs, same hash; changing the challenge, direction, photo
 * or any key landmark changes it. Throws TypeError on an empty
 * challenge/photoHash or unknown direction — those are caller bugs,
 * and silently hashing them would mint a valid-looking proof.
 */
export function stepProofHash(
  challenge: string,
  direction: FaceDirection,
  photoHash: string,
  landmarks: LandmarkInput,
  previousHash?: string,
): string {
  if (typeof challenge !== "string" || challenge.trim() === "") {
    throw new TypeError("stepProofHash: challenge must be a non-empty string");
  }
  if (!FACE_STEP_ORDER.includes(direction)) {
    throw new TypeError(`stepProofHash: unknown direction ${String(direction)}`);
  }
  if (typeof photoHash !== "string" || photoHash.trim() === "") {
    throw new TypeError("stepProofHash: photoHash must be a non-empty string");
  }
  if (previousHash !== undefined && previousHash.trim() === "") {
    throw new TypeError("stepProofHash: previousHash must be non-empty when given");
  }
  const canonical = JSON.stringify([
    "tapone-face-proof:v1",
    challenge,
    direction,
    photoHash.trim().toLowerCase(),
    previousHash ?? "",
    landmarkHashInput(landmarks),
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Timing. A real guided scan takes seconds: each step needs the
// movement held (client HOLD_MS 600ms) plus capture, so steps closer
// than 500ms apart were not performed in sequence. The whole scan
// must finish within 180s of the challenge being issued, and no step
// may predate the challenge (replayed old scan) or sit in the future.
// ---------------------------------------------------------------------------

/** Minimum spacing between consecutive step timestamps. */
export const MIN_STEP_SPACING_MS = 500;
/** Max age of the challenge / total span of the scan. */
export const MAX_SCAN_DURATION_MS = 180_000;

/**
 * True when step timestamps (ms, in FACE_STEP_ORDER, stamped on the
 * server clock at receipt) form a plausible live sequence for a
 * challenge issued at challengeCreatedMs, judged at nowMs: at least
 * two steps, strictly ordered with >= 500ms between consecutive
 * steps, first step not before the challenge, last step and now
 * within 180s of the challenge, and nothing in the future. Exact
 * step count is the caller's check (normally 5, one per direction).
 */
export function validateStepTiming(
  timestampsMs: readonly number[],
  challengeCreatedMs: number,
  nowMs: number,
): boolean {
  if (!timestampsMs || timestampsMs.length < 2) return false;
  if (!Number.isFinite(challengeCreatedMs) || !Number.isFinite(nowMs)) return false;
  if (challengeCreatedMs > nowMs) return false;
  if (nowMs - challengeCreatedMs > MAX_SCAN_DURATION_MS) return false;
  for (let i = 0; i < timestampsMs.length; i++) {
    const t = timestampsMs[i]!;
    if (!Number.isFinite(t)) return false;
    if (t < challengeCreatedMs) return false; // predates challenge: replay
    if (t > nowMs) return false; // future
    if (t - challengeCreatedMs > MAX_SCAN_DURATION_MS) return false;
    if (i > 0 && t - timestampsMs[i - 1]! < MIN_STEP_SPACING_MS) return false;
  }
  const first = timestampsMs[0]!;
  const last = timestampsMs[timestampsMs.length - 1]!;
  if (last - first > MAX_SCAN_DURATION_MS) return false;
  return true;
}
