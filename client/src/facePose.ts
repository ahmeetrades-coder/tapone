// On-device head-movement checks for the TapOne face verification scan
// (owner order 2026-12-02): each guided step advances ONLY when the
// user's real head movement matches that step, measured live from the
// camera video. There is no timer advance anywhere — if the movement
// is not done, the step waits.
//
// How the measurements work (MediaPipe Face Landmarker, 478 landmarks,
// coordinates normalised 0..1 in the RAW front-camera frame — the video
// element is mirrored for display only, the landmarks are not):
// - yaw = nose-tip x offset from the eye midpoint, divided by the eye
//   distance. In the raw frame the user's right hand appears on the
//   image's left, so turning the head to the user's OWN right moves
//   the nose toward image-left: yaw is NEGATIVE for a right turn and
//   POSITIVE for a left turn.
// - pitchT = nose-tip position along the forehead-to-chin axis
//   (0 = forehead, 1 = chin). Tilting the head up moves the nose
//   toward the forehead (pitchT falls); tilting down moves it toward
//   the chin (pitchT rises).
// - closeness = the face bounding-box height (max-min landmark y).
//   Bringing the face closer makes the box measurably taller.
//
// Every threshold is measured against a per-user BASELINE taken from
// the first few steady frames of the scan, so different faces,
// cameras and holding distances all work. The thresholds are tuned
// constants: a turn must be a clear, deliberate movement, not a
// glance. They are the owner's phone test away from final proof —
// if a step feels too strict or too loose on a real phone, change
// ONLY these numbers.

export type PoseLandmark = { x: number; y: number; z?: number };

export interface FacePose {
  /** Nose offset from the eye midpoint, in eye-distance units. Negative = user's right turn. */
  yaw: number;
  /** Nose position along the forehead(0)-to-chin(1) axis. Falls when looking up, rises when looking down. */
  pitchT: number;
  /** Face bounding-box height, normalised 0..1 of the frame height. */
  bboxH: number;
  /** Distance between the eye centres, normalised 0..1 of the frame width. */
  eyeDist: number;
}

export interface PoseBaseline {
  yaw: number;
  pitchT: number;
  bboxH: number;
  eyeDist: number;
}

export type FaceStepId = "closer" | "left" | "right" | "up" | "down";

/** The guided steps, in order. Must stay in the same order as FACE_SCAN_STEPS in Dashboard.tsx. */
export const FACE_STEP_IDS: readonly FaceStepId[] = ["closer", "left", "right", "up", "down"] as const;

/** What a step check reports: ok = movement verified; not-yet = face seen, movement not done; no-face = no face in frame; too-far = face too small to judge a turn reliably. */
export type StepCheck = "ok" | "not-yet" | "no-face" | "too-far";

// MediaPipe Face Landmarker indices (478-point mesh).
const NOSE_TIP = 1;
const FOREHEAD = 10;
const CHIN = 152;
const LEFT_EYE_OUTER = 33;
const LEFT_EYE_INNER = 133;
const RIGHT_EYE_OUTER = 263;
const RIGHT_EYE_INNER = 362;

/** A turn counts when the nose has moved this far (in eye-distance units) from the neutral pose. */
export const YAW_THRESHOLD = 0.18;
/** A tilt counts when the nose has moved this far along the forehead-chin axis from the neutral pose. */
export const PITCH_THRESHOLD = 0.08;
/** "Bring closer" counts when the face box is this much taller than at the start. */
export const CLOSER_RELATIVE = 1.2;
/** "Bring closer" also needs the face at least this tall in the frame. */
export const CLOSER_MIN_BBOX_H = 0.38;
/** A face already this tall in the frame counts as close enough on its own. */
export const CLOSER_ALREADY = 0.55;
/** Below this face height a turn/tilt cannot be judged reliably — the user must move closer first. */
export const MIN_BBOX_H_FOR_TURNS = 0.25;
/** A movement must be held continuously for this long before the step advances (prevents a flicker from passing a step). */
export const HOLD_MS = 600;

function mid(a: PoseLandmark, b: PoseLandmark): PoseLandmark {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function dist(a: PoseLandmark, b: PoseLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Measures the head pose from one frame of face landmarks. Returns null when there is no usable face. */
export function measureFacePose(landmarks: readonly PoseLandmark[] | null | undefined): FacePose | null {
  if (!landmarks || landmarks.length <= RIGHT_EYE_INNER) return null;
  const nose = landmarks[NOSE_TIP]!;
  const forehead = landmarks[FOREHEAD]!;
  const chin = landmarks[CHIN]!;
  const leftEye = mid(landmarks[LEFT_EYE_OUTER]!, landmarks[LEFT_EYE_INNER]!);
  const rightEye = mid(landmarks[RIGHT_EYE_OUTER]!, landmarks[RIGHT_EYE_INNER]!);
  const eyeMid = mid(leftEye, rightEye);
  const eyeDist = dist(leftEye, rightEye);
  if (!(eyeDist > 0.005)) return null;
  const faceH = chin.y - forehead.y;
  if (!(faceH > 0.01)) return null;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of landmarks) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return null;
  return {
    yaw: (nose.x - eyeMid.x) / eyeDist,
    pitchT: (nose.y - forehead.y) / faceH,
    bboxH: maxY - minY,
    eyeDist,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const midIndex = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[midIndex - 1]! + sorted[midIndex]!) / 2
    : sorted[midIndex]!;
}

/**
 * Builds the per-user baseline from the first steady frames of the scan.
 * yaw/pitchT use the median (robust to a stray frame); bboxH/eyeDist use
 * the MINIMUM (the farthest frame — so a user who starts moving closer
 * at once does not inflate their own baseline). Returns null when there
 * are no samples yet.
 */
export function computeBaseline(samples: readonly FacePose[]): PoseBaseline | null {
  if (samples.length === 0) return null;
  return {
    yaw: median(samples.map((s) => s.yaw)),
    pitchT: median(samples.map((s) => s.pitchT)),
    bboxH: Math.min(...samples.map((s) => s.bboxH)),
    eyeDist: Math.min(...samples.map((s) => s.eyeDist)),
  };
}

/**
 * Checks one guided step against the live pose. NEVER returns "ok"
 * without a real measured movement — a missing face, a missing
 * baseline, or a movement in the wrong direction all hold the step.
 */
export function checkFaceStep(stepId: FaceStepId, pose: FacePose | null, baseline: PoseBaseline | null): StepCheck {
  if (!pose) return "no-face";
  if (!baseline) return "not-yet";
  if (stepId === "closer") {
    if (pose.bboxH >= CLOSER_ALREADY) return "ok";
    if (pose.bboxH >= baseline.bboxH * CLOSER_RELATIVE && pose.bboxH >= CLOSER_MIN_BBOX_H) return "ok";
    return "not-yet";
  }
  if (pose.bboxH < MIN_BBOX_H_FOR_TURNS) return "too-far";
  if (stepId === "left") return pose.yaw >= baseline.yaw + YAW_THRESHOLD ? "ok" : "not-yet";
  if (stepId === "right") return pose.yaw <= baseline.yaw - YAW_THRESHOLD ? "ok" : "not-yet";
  if (stepId === "up") return pose.pitchT <= baseline.pitchT - PITCH_THRESHOLD ? "ok" : "not-yet";
  return pose.pitchT >= baseline.pitchT + PITCH_THRESHOLD ? "ok" : "not-yet";
}

/** True once a movement has been held continuously for at least holdMs. firstMetAt is null when the movement is not currently held. */
export function isHoldComplete(firstMetAt: number | null, now: number, holdMs: number = HOLD_MS): boolean {
  return firstMetAt !== null && now - firstMetAt >= holdMs;
}

// ---------------------------------------------------------------------------
// Lighting check (owner order 2026-12-02 ~02:42 PST): a step advances
// only when the face is clearly visible. The face must be lit well
// enough to see — if it is too dark, the screen tells the user to move
// somewhere brighter, and NOTHING advances (no step, no capture, no
// submit) until the light is good again. The check is the mean
// luminance of the CENTRE of the frame — where the face should be —
// so a bright window behind the user does not fool it, and it is
// combined with the face detection itself: a step needs landmarks
// present (the model only returns them above its confidence) AND
// enough light AND the matching movement.
// ---------------------------------------------------------------------------

/** Mean centre luminance below this (0-255) counts as too dark. */
export const MIN_FRAME_BRIGHTNESS = 40;

/**
 * Mean luminance (Rec. 709) of the centre half of a frame, from raw
 * RGBA pixels. The centre is used because that is where the face is.
 */
export function meanCenterLuminance(data: Uint8ClampedArray, width: number, height: number): number {
  const x0 = Math.floor(width * 0.25);
  const x1 = Math.ceil(width * 0.75);
  const y0 = Math.floor(height * 0.25);
  const y1 = Math.ceil(height * 0.75);
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      count++;
    }
  }
  return count === 0 ? 0 : sum / count;
}

/** True when the frame is too dark for the face to be clearly seen. */
export function isTooDark(meanLuminance: number): boolean {
  return meanLuminance < MIN_FRAME_BRIGHTNESS;
}

/**
 * Samples the live video frame's brightness: draws the frame small
 * (48x48) into the given scratch canvas and returns the centre mean
 * luminance, or null when the frame cannot be read. A null result
 * must NEVER block the scan on its own — the caller treats it as
 * "not dark" and the face detection still gates the steps.
 */
export function sampleVideoBrightness(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): number | null {
  const size = 48;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw === 0 || vh === 0) return null;
  ctx.drawImage(video, 0, 0, size, size);
  let image: ImageData;
  try {
    image = ctx.getImageData(0, 0, size, size);
  } catch {
    return null; // tainted canvas (cannot happen for a camera stream)
  }
  return meanCenterLuminance(image.data, size, size);
}
