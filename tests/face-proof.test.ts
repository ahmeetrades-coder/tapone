// Server face-proof helpers: synthetic landmark sets built to satisfy
// the client formulas in client/src/facePose.ts —
//   yaw    = (nose.x - eyeMid.x) / eyeDist   (positive = left turn)
//   pitchT = (nose.y - forehead.y) / (chin.y - forehead.y)
//            (falls = up, rises = down)
// Neutral face: forehead (0.50,0.15), chin (0.50,0.75) so faceH=0.60
// and bboxH=0.60; nose (0.50,0.45) so pitchT=0.50; eye centres
// (0.38,0.35)/(0.62,0.35) so eyeDist=0.24, eyeMid x=0.50, yaw=0.
import { describe, expect, test } from "bun:test";
import {
  geometrySignature,
  landmarkHashInput,
  measurePoseFromLandmarks,
  sameFaceGeometry,
  stepProofHash,
  validateDirectionPose,
  validateStepTiming,
  type FacePose,
  type LandmarkPoint,
} from "../server/src/faceProof";

type Points = Record<number, LandmarkPoint>;

function neutralFace(overrides: Points = {}): Points {
  return {
    1: { x: 0.5, y: 0.45 }, // nose tip
    10: { x: 0.5, y: 0.15 }, // forehead
    33: { x: 0.32, y: 0.35 }, // eye outer
    61: { x: 0.42, y: 0.62 }, // mouth corner
    133: { x: 0.44, y: 0.35 }, // eye inner
    152: { x: 0.5, y: 0.75 }, // chin
    172: { x: 0.36, y: 0.68 }, // jaw
    234: { x: 0.28, y: 0.48 }, // cheek
    263: { x: 0.68, y: 0.35 }, // other eye outer
    291: { x: 0.58, y: 0.62 }, // mouth corner
    362: { x: 0.56, y: 0.35 }, // other eye inner
    397: { x: 0.64, y: 0.68 }, // jaw
    454: { x: 0.72, y: 0.48 }, // cheek
    ...overrides,
  };
}

/** Uniform scale about a centre (face nearer/farther, same proportions). */
function scaled(points: Points, scale: number, cx = 0.5, cy = 0.45): Points {
  const out: Points = {};
  for (const [k, p] of Object.entries(points)) {
    out[Number(k)] = { x: cx + (p.x - cx) * scale, y: cy + (p.y - cy) * scale };
  }
  return out;
}

function translated(points: Points, dx: number, dy: number): Points {
  const out: Points = {};
  for (const [k, p] of Object.entries(points)) {
    out[Number(k)] = { x: p.x + dx, y: p.y + dy };
  }
  return out;
}

// Left turn: nose moves +x (yaw positive in the raw frame) and the
// horizontal spans foreshorten a little, cheeks least (silhouette).
// Eye centres 0.395/0.605 -> eyeDist 0.21, yaw = 0.055/0.21 = 0.262.
const leftFace = (): Points =>
  neutralFace({
    1: { x: 0.555, y: 0.45 },
    33: { x: 0.34, y: 0.35 },
    133: { x: 0.45, y: 0.35 },
    263: { x: 0.66, y: 0.35 },
    362: { x: 0.55, y: 0.35 },
    61: { x: 0.43, y: 0.62 },
    291: { x: 0.57, y: 0.62 },
    234: { x: 0.29, y: 0.48 },
    454: { x: 0.71, y: 0.48 },
    172: { x: 0.37, y: 0.68 },
    397: { x: 0.63, y: 0.68 },
  });

// Right turn is the mirror image: yaw = -0.262.
const rightFace = (): Points => {
  const out: Points = {};
  for (const [k, p] of Object.entries(leftFace())) {
    out[Number(k)] = { x: 1 - p.x, y: p.y };
  }
  return out;
};

// Pitch: vertical spans compress (x0.92 about y=0.45) and the
// protruding nose shifts extra toward forehead (up) or chin (down).
// forehead y=0.174, chin y=0.726, faceH=0.552;
// up nose y=0.40 -> pitchT=0.409; down nose y=0.50 -> pitchT=0.591.
function pitchedFace(direction: "up" | "down"): Points {
  const out: Points = {};
  for (const [k, p] of Object.entries(neutralFace())) {
    out[Number(k)] = { x: p.x, y: 0.45 + (p.y - 0.45) * 0.92 };
  }
  out[1] = { x: 0.5, y: direction === "up" ? 0.4 : 0.5 };
  return out;
}

const baseline = measurePoseFromLandmarks(neutralFace())!;

describe("measurePoseFromLandmarks", () => {
  test("neutral face: yaw 0, pitchT 0.5, bboxH 0.6, eyeDist 0.24", () => {
    expect(baseline.yaw).toBeCloseTo(0, 10);
    expect(baseline.pitchT).toBeCloseTo(0.5, 10);
    expect(baseline.bboxH).toBeCloseTo(0.6, 10);
    expect(baseline.eyeDist).toBeCloseTo(0.24, 10);
  });

  test("left turn gives positive yaw, right turn negative", () => {
    expect(measurePoseFromLandmarks(leftFace())!.yaw).toBeCloseTo(0.262, 3);
    expect(measurePoseFromLandmarks(rightFace())!.yaw).toBeCloseTo(-0.262, 3);
  });

  test("pitchT falls looking up and rises looking down", () => {
    expect(measurePoseFromLandmarks(pitchedFace("up"))!.pitchT).toBeCloseTo(0.409, 3);
    expect(measurePoseFromLandmarks(pitchedFace("down"))!.pitchT).toBeCloseTo(0.591, 3);
  });

  test("sparse 478 array and record forms measure identically", () => {
    const arr: (LandmarkPoint | undefined)[] = new Array(478);
    for (const [k, p] of Object.entries(leftFace())) arr[Number(k)] = p;
    expect(measurePoseFromLandmarks(arr)).toEqual(measurePoseFromLandmarks(leftFace()));
  });

  test("implausible submissions return null", () => {
    expect(measurePoseFromLandmarks(null)).toBeNull();
    expect(measurePoseFromLandmarks(undefined)).toBeNull();
    expect(measurePoseFromLandmarks({})).toBeNull();
    // Missing nose.
    const noNose = neutralFace();
    delete noNose[1];
    expect(measurePoseFromLandmarks(noNose)).toBeNull();
    // Coordinate far outside any camera frame.
    expect(measurePoseFromLandmarks(neutralFace({ 1: { x: 1.5, y: 0.45 } }))).toBeNull();
    expect(measurePoseFromLandmarks(neutralFace({ 1: { x: Number.NaN, y: 0.45 } }))).toBeNull();
    // Eyes collapsed onto each other: eyeDist ~0.
    expect(
      measurePoseFromLandmarks(
        neutralFace({
          33: { x: 0.49, y: 0.35 },
          133: { x: 0.5, y: 0.35 },
          263: { x: 0.51, y: 0.35 },
          362: { x: 0.5, y: 0.35 },
        }),
      ),
    ).toBeNull();
    // Forehead below chin.
    expect(
      measurePoseFromLandmarks(
        neutralFace({ 10: { x: 0.5, y: 0.75 }, 152: { x: 0.5, y: 0.15 } }),
      ),
    ).toBeNull();
    // Index beyond the 478-point mesh.
    expect(measurePoseFromLandmarks({ ...neutralFace(), 478: { x: 0.5, y: 0.5 } })).toBeNull();
  });
});

describe("validateDirectionPose", () => {
  test("each performed direction passes against the neutral baseline", () => {
    const closer = measurePoseFromLandmarks(scaled(neutralFace(), 1.15))!;
    expect(validateDirectionPose("closer", closer, baseline)).toBe(true);
    expect(validateDirectionPose("left", measurePoseFromLandmarks(leftFace()), baseline)).toBe(true);
    expect(validateDirectionPose("right", measurePoseFromLandmarks(rightFace()), baseline)).toBe(true);
    expect(validateDirectionPose("up", measurePoseFromLandmarks(pitchedFace("up")), baseline)).toBe(true);
    expect(validateDirectionPose("down", measurePoseFromLandmarks(pitchedFace("down")), baseline)).toBe(true);
  });

  test("wrong direction and neutral pose fail every direction step", () => {
    const left = measurePoseFromLandmarks(leftFace());
    const right = measurePoseFromLandmarks(rightFace());
    const up = measurePoseFromLandmarks(pitchedFace("up"));
    const down = measurePoseFromLandmarks(pitchedFace("down"));
    expect(validateDirectionPose("right", left, baseline)).toBe(false);
    expect(validateDirectionPose("left", right, baseline)).toBe(false);
    expect(validateDirectionPose("down", up, baseline)).toBe(false);
    expect(validateDirectionPose("up", down, baseline)).toBe(false);
    for (const d of ["left", "right", "up", "down"] as const) {
      expect(validateDirectionPose(d, baseline, baseline)).toBe(false);
    }
  });

  test("threshold boundaries match the client (>=, not >)", () => {
    // Literal baseline: a measured baseline carries float noise
    // (pitchT 0.5000...01) that would blur the exact boundary.
    const literal: FacePose = { yaw: 0, pitchT: 0.5, bboxH: 0.6, eyeDist: 0.24 };
    const at = (patch: Partial<FacePose>): FacePose => ({ ...literal, ...patch });
    expect(validateDirectionPose("left", at({ yaw: 0.18 }), literal)).toBe(true);
    expect(validateDirectionPose("left", at({ yaw: 0.179 }), literal)).toBe(false);
    expect(validateDirectionPose("right", at({ yaw: -0.18 }), literal)).toBe(true);
    expect(validateDirectionPose("up", at({ pitchT: 0.42 }), literal)).toBe(true);
    expect(validateDirectionPose("up", at({ pitchT: 0.421 }), literal)).toBe(false);
    expect(validateDirectionPose("down", at({ pitchT: 0.58 }), literal)).toBe(true);
    expect(validateDirectionPose("down", at({ pitchT: 0.579 }), literal)).toBe(false);
  });

  test("a real turn on a too-small face fails (bboxH < 0.25)", () => {
    // Same yaw as the left turn, scaled down to bboxH 0.21.
    const tinyLeft = measurePoseFromLandmarks(scaled(leftFace(), 0.35))!;
    expect(tinyLeft.yaw).toBeCloseTo(0.262, 3);
    expect(tinyLeft.bboxH).toBeLessThan(0.25);
    expect(validateDirectionPose("left", tinyLeft, baseline)).toBe(false);
    // Exactly 0.25 is judgeable.
    expect(
      validateDirectionPose("left", { ...baseline, yaw: 0.3, bboxH: 0.25 }, baseline),
    ).toBe(true);
  });

  test("closer: relative growth from a far baseline, and not-yet-closer fails", () => {
    const farBaseline = measurePoseFromLandmarks(scaled(neutralFace(), 0.65))!; // bboxH 0.39
    const closer = measurePoseFromLandmarks(scaled(neutralFace(), 0.85))!; // bboxH 0.51
    const barely = measurePoseFromLandmarks(scaled(neutralFace(), 0.7))!; // bboxH 0.42
    expect(validateDirectionPose("closer", closer, farBaseline)).toBe(true);
    expect(validateDirectionPose("closer", barely, farBaseline)).toBe(false);
    expect(validateDirectionPose("closer", farBaseline, farBaseline)).toBe(false);
  });

  test("missing pose or baseline never passes", () => {
    expect(validateDirectionPose("left", null, baseline)).toBe(false);
    expect(validateDirectionPose("left", baseline, null)).toBe(false);
    expect(validateDirectionPose("left", undefined, undefined)).toBe(false);
  });
});

describe("geometrySignature / sameFaceGeometry", () => {
  test("signature ratios for the neutral face", () => {
    const sig = geometrySignature(neutralFace())!;
    expect(sig.eyeDistToFaceH).toBeCloseTo(0.24 / 0.6, 10);
    expect(sig.mouthWidthToEyeDist).toBeCloseTo(0.16 / 0.24, 10);
    expect(sig.cheekWidthToEyeDist).toBeCloseTo(0.44 / 0.24, 10);
    expect(sig.jawWidthToEyeDist).toBeCloseTo(0.28 / 0.24, 10);
    expect(sig.eyeToChinToFaceH).toBeCloseTo(0.4 / 0.6, 10);
    expect(sig.mouthWidthToCheekWidth).toBeCloseTo(0.16 / 0.44, 10);
    expect(sig.eyeWidthToEyeDist).toBeCloseTo(0.12 / 0.24, 10);
  });

  test("invariant to translation and uniform scale", () => {
    const moved = geometrySignature(translated(scaled(neutralFace(), 0.8), 0.05, -0.03))!;
    const original = geometrySignature(neutralFace())!;
    for (const key of Object.keys(original) as (keyof typeof original)[]) {
      expect(moved[key]).toBeCloseTo(original[key], 10);
    }
  });

  test("the five steps of one face are consistent", () => {
    const sigs = [
      geometrySignature(scaled(neutralFace(), 1.15)), // closer
      geometrySignature(leftFace()),
      geometrySignature(rightFace()),
      geometrySignature(pitchedFace("up")),
      geometrySignature(pitchedFace("down")),
    ];
    expect(sigs.every((s) => s !== null)).toBe(true);
    expect(sameFaceGeometry(sigs)).toBe(true);
  });

  test("a wildly different face swapped into one step fails", () => {
    // Much wider mouth, narrower cheeks/jaw, longer lower face.
    const other = neutralFace({
      61: { x: 0.35, y: 0.66 },
      291: { x: 0.65, y: 0.66 },
      234: { x: 0.34, y: 0.48 },
      454: { x: 0.66, y: 0.48 },
      172: { x: 0.42, y: 0.7 },
      397: { x: 0.58, y: 0.7 },
    });
    const sigs = [
      geometrySignature(neutralFace()),
      geometrySignature(leftFace()),
      geometrySignature(other),
      geometrySignature(pitchedFace("up")),
    ];
    expect(sameFaceGeometry(sigs)).toBe(false);
    expect(
      sameFaceGeometry([geometrySignature(neutralFace()), geometrySignature(other)]),
    ).toBe(false);
  });

  test("missing geometry points and too few signatures fail", () => {
    const noMouth = neutralFace();
    delete noMouth[61];
    expect(geometrySignature(noMouth)).toBeNull();
    expect(sameFaceGeometry([])).toBe(false);
    expect(sameFaceGeometry([geometrySignature(neutralFace())])).toBe(false);
    expect(sameFaceGeometry([geometrySignature(neutralFace()), null])).toBe(false);
  });
});

describe("stepProofHash / landmarkHashInput", () => {
  const challenge = "challenge-abc-123";
  const photoHash = "a".repeat(64);

  test("deterministic sha256 hex, stable across input forms", () => {
    const h1 = stepProofHash(challenge, "left", photoHash, leftFace());
    const h2 = stepProofHash(challenge, "left", photoHash, leftFace());
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    const arr: (LandmarkPoint | undefined)[] = new Array(478);
    for (const [k, p] of Object.entries(leftFace())) arr[Number(k)] = p;
    expect(stepProofHash(challenge, "left", photoHash, arr)).toBe(h1);
  });

  test("changes with challenge, direction, photo and landmarks", () => {
    const base = stepProofHash(challenge, "left", photoHash, leftFace());
    expect(stepProofHash("challenge-xyz-999", "left", photoHash, leftFace())).not.toBe(base);
    expect(stepProofHash(challenge, "right", photoHash, leftFace())).not.toBe(base);
    expect(stepProofHash(challenge, "left", "b".repeat(64), leftFace())).not.toBe(base);
    const movedNose = leftFace();
    movedNose[1] = { x: 0.565, y: 0.45 };
    expect(stepProofHash(challenge, "left", photoHash, movedNose)).not.toBe(base);
  });

  test("chain: previousHash is committed to", () => {
    const step1 = stepProofHash(challenge, "closer", photoHash, neutralFace());
    const chained = stepProofHash(challenge, "left", photoHash, leftFace(), step1);
    const unchained = stepProofHash(challenge, "left", photoHash, leftFace());
    const wrongChain = stepProofHash(challenge, "left", photoHash, leftFace(), "f".repeat(64));
    expect(chained).not.toBe(unchained);
    expect(chained).not.toBe(wrongChain);
    expect(stepProofHash(challenge, "left", photoHash, leftFace(), step1)).toBe(chained);
  });

  test("sub-quantum landmark noise does not change the hash", () => {
    const jittered = leftFace();
    jittered[1] = { x: 0.5554, y: 0.4504 }; // same 0.001 bucket
    expect(landmarkHashInput(jittered)).toBe(landmarkHashInput(leftFace()));
    expect(stepProofHash(challenge, "left", photoHash, jittered)).toBe(
      stepProofHash(challenge, "left", photoHash, leftFace()),
    );
  });

  test("empty challenge/photoHash are caller bugs and throw", () => {
    expect(() => stepProofHash("", "left", photoHash, leftFace())).toThrow(TypeError);
    expect(() => stepProofHash(challenge, "left", "  ", leftFace())).toThrow(TypeError);
  });
});

describe("validateStepTiming", () => {
  const created = 1_000_000;
  const good = [created + 2_000, created + 5_000, created + 8_000, created + 11_000, created + 14_000];

  test("a plausible live sequence passes", () => {
    expect(validateStepTiming(good, created, created + 15_000)).toBe(true);
    // Exactly 500ms spacing is allowed.
    expect(validateStepTiming([created, created + 500], created, created + 500)).toBe(true);
  });

  test("too-fast steps fail", () => {
    const fast = [created + 2_000, created + 2_499, created + 5_000];
    expect(validateStepTiming(fast, created, created + 6_000)).toBe(false);
    // All steps at the same instant (scripted submit) fails.
    expect(
      validateStepTiming([created + 1_000, created + 1_000], created, created + 2_000),
    ).toBe(false);
  });

  test("replay: steps predating the challenge fail", () => {
    const replayed = [created - 10_000, created - 7_000, created - 4_000];
    expect(validateStepTiming(replayed, created, created + 1_000)).toBe(false);
    const mixed = [created - 1, created + 3_000, created + 6_000];
    expect(validateStepTiming(mixed, created, created + 7_000)).toBe(false);
  });

  test("expired: finishing or submitting after 180s fails", () => {
    const slow = [created + 60_000, created + 120_000, created + 181_000];
    expect(validateStepTiming(slow, created, created + 181_000)).toBe(false);
    // Steps were timely but the proof is submitted after expiry.
    expect(validateStepTiming(good, created, created + 180_001)).toBe(false);
    // Exactly at the 180s limit still passes.
    expect(validateStepTiming(good, created, created + 180_000)).toBe(true);
  });

  test("future, out-of-order and degenerate inputs fail", () => {
    expect(validateStepTiming(good, created, created + 13_000)).toBe(false); // last step future
    const outOfOrder = [created + 5_000, created + 2_000, created + 8_000];
    expect(validateStepTiming(outOfOrder, created, created + 9_000)).toBe(false);
    expect(validateStepTiming([], created, created)).toBe(false);
    expect(validateStepTiming([created + 1_000], created, created + 2_000)).toBe(false);
    expect(validateStepTiming([created + 1_000, Number.NaN], created, created + 2_000)).toBe(false);
  });
});
