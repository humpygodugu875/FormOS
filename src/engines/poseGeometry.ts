import type { PoseFrame, PoseLandmark } from '../types/contracts';

/**
 * MediaPipe BlazePose 33-landmark indices used for squat analysis.
 */
export const POSE_INDEX = {
  NOSE: 0,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
} as const;

export type LandmarkSpace = 'world_3d' | 'image_2d';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface KneeAnkleAlignment {
  space: LandmarkSpace;
  leftOffsetNorm: number | null;
  rightOffsetNorm: number | null;
  kneeToAnkleWidthRatio: number | null;
}

export interface PoseJointMetrics {
  space: LandmarkSpace;
  leftKneeAngleDeg: number | null;
  rightKneeAngleDeg: number | null;
  leftHipAngleDeg: number | null;
  rightHipAngleDeg: number | null;
  torsoInclinationDeg: number | null;
  hipMidpointImageY: number | null;
  hipDisplacementImage: number | null;
  kneeAnkleAlignment: KneeAnkleAlignment;
}

export interface GeometryOptions {
  minVisibility?: number;
  imageAspectRatio?: number;
  baselineHipImageY?: number | null;
}

const DEFAULT_MIN_VISIBILITY = 0.45;
const EPSILON = 1e-6;

function isFiniteLandmark(lm: PoseLandmark | undefined): lm is PoseLandmark {
  return (
    lm !== undefined &&
    Number.isFinite(lm.x) &&
    Number.isFinite(lm.y) &&
    Number.isFinite(lm.z)
  );
}

function hasSufficientVisibility(
  imageLandmark: PoseLandmark | undefined,
  minVisibility: number,
): boolean {
  if (!isFiniteLandmark(imageLandmark)) {
    return false;
  }
  if (typeof imageLandmark.visibility !== 'number') {
    return true;
  }
  return Number.isFinite(imageLandmark.visibility) && imageLandmark.visibility >= minVisibility;
}

/**
 * Selects 3D world landmarks when valid (metric, aspect-invariant), while checking
 * visibility against normalized image landmarks. Falls back to aspect-corrected 2D
 * image coordinates when worldLandmarks are absent or incomplete.
 */
function getPoint(
  frame: PoseFrame,
  index: number,
  minVisibility: number,
  imageAspectRatio: number,
): { point: Vec3; space: LandmarkSpace } | null {
  const imageLm = frame.landmarks[index];
  if (!hasSufficientVisibility(imageLm, minVisibility)) {
    return null;
  }

  const worldLm = frame.worldLandmarks?.[index];
  if (isFiniteLandmark(worldLm)) {
    return {
      point: { x: worldLm.x, y: worldLm.y, z: worldLm.z },
      space: 'world_3d',
    };
  }

  // Fallback: aspect-correct normalized x so angle geometry is not skewed by non-square video.
  // Omit uncalibrated normalized z in 2D fallback to avoid monocular depth distortion.
  return {
    point: { x: imageLm.x * imageAspectRatio, y: imageLm.y, z: 0 },
    space: 'image_2d',
  };
}

/**
 * Computes the interior angle (degrees, 0..180) at vertex B formed by vectors BA and BC.
 */
export function computeAngleDeg(a: Vec3, b: Vec3, c: Vec3): number | null {
  if (
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(a.z) ||
    !Number.isFinite(b.x) ||
    !Number.isFinite(b.y) ||
    !Number.isFinite(b.z) ||
    !Number.isFinite(c.x) ||
    !Number.isFinite(c.y) ||
    !Number.isFinite(c.z)
  ) {
    return null;
  }

  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const baz = a.z - b.z;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const bcz = c.z - b.z;

  const normBA = Math.hypot(bax, bay, baz);
  const normBC = Math.hypot(bcx, bcy, bcz);
  if (normBA <= EPSILON || normBC <= EPSILON) {
    return null;
  }

  const dot = bax * bcx + bay * bcy + baz * bcz;
  const cosTheta = Math.max(-1, Math.min(1, dot / (normBA * normBC)));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

function computeJointTripletAngle(
  frame: PoseFrame,
  idxA: number,
  idxB: number,
  idxC: number,
  options: GeometryOptions = {},
): { angleDeg: number | null; space: LandmarkSpace | null } {
  const minVisibility = options.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const aspectRatio = options.imageAspectRatio ?? 16 / 9;

  const a = getPoint(frame, idxA, minVisibility, aspectRatio);
  const b = getPoint(frame, idxB, minVisibility, aspectRatio);
  const c = getPoint(frame, idxC, minVisibility, aspectRatio);

  if (!a || !b || !c) {
    return { angleDeg: null, space: null };
  }

  // Keep all three points in the same coordinate space if mixed availability occurs.
  if (a.space !== b.space || b.space !== c.space) {
    const imgA = frame.landmarks[idxA];
    const imgB = frame.landmarks[idxB];
    const imgC = frame.landmarks[idxC];
    if (!imgA || !imgB || !imgC) {
      return { angleDeg: null, space: null };
    }
    const angleDeg = computeAngleDeg(
      { x: imgA.x * aspectRatio, y: imgA.y, z: 0 },
      { x: imgB.x * aspectRatio, y: imgB.y, z: 0 },
      { x: imgC.x * aspectRatio, y: imgC.y, z: 0 },
    );
    return { angleDeg, space: angleDeg !== null ? 'image_2d' : null };
  }

  const angleDeg = computeAngleDeg(a.point, b.point, c.point);
  return { angleDeg, space: angleDeg !== null ? a.space : null };
}

export function computeLeftKneeAngle(
  frame: PoseFrame,
  options: GeometryOptions = {},
): number | null {
  return computeJointTripletAngle(
    frame,
    POSE_INDEX.LEFT_HIP,
    POSE_INDEX.LEFT_KNEE,
    POSE_INDEX.LEFT_ANKLE,
    options,
  ).angleDeg;
}

export function computeRightKneeAngle(
  frame: PoseFrame,
  options: GeometryOptions = {},
): number | null {
  return computeJointTripletAngle(
    frame,
    POSE_INDEX.RIGHT_HIP,
    POSE_INDEX.RIGHT_KNEE,
    POSE_INDEX.RIGHT_ANKLE,
    options,
  ).angleDeg;
}

export function computeLeftHipAngle(
  frame: PoseFrame,
  options: GeometryOptions = {},
): number | null {
  return computeJointTripletAngle(
    frame,
    POSE_INDEX.LEFT_SHOULDER,
    POSE_INDEX.LEFT_HIP,
    POSE_INDEX.LEFT_KNEE,
    options,
  ).angleDeg;
}

export function computeRightHipAngle(
  frame: PoseFrame,
  options: GeometryOptions = {},
): number | null {
  return computeJointTripletAngle(
    frame,
    POSE_INDEX.RIGHT_SHOULDER,
    POSE_INDEX.RIGHT_HIP,
    POSE_INDEX.RIGHT_KNEE,
    options,
  ).angleDeg;
}

/**
 * Computes normalized image-space hip midpoint Y (0 at top, 1 at bottom) and downward
 * displacement relative to a standing baseline. Image space is used because MediaPipe
 * worldLandmarks place the coordinate origin at the hip midpoint itself.
 */
export function computeHipDisplacement(
  frame: PoseFrame,
  baselineHipImageY: number | null,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): { hipMidpointImageY: number | null; displacement: number | null } {
  const leftHip = frame.landmarks[POSE_INDEX.LEFT_HIP];
  const rightHip = frame.landmarks[POSE_INDEX.RIGHT_HIP];

  const leftValid = hasSufficientVisibility(leftHip, minVisibility);
  const rightValid = hasSufficientVisibility(rightHip, minVisibility);

  let hipMidpointImageY: number | null = null;
  if (leftValid && rightValid) {
    hipMidpointImageY = (leftHip.y + rightHip.y) / 2;
  } else if (leftValid) {
    hipMidpointImageY = leftHip.y;
  } else if (rightValid) {
    hipMidpointImageY = rightHip.y;
  }

  if (hipMidpointImageY === null || baselineHipImageY === null || !Number.isFinite(baselineHipImageY)) {
    return { hipMidpointImageY, displacement: null };
  }

  return {
    hipMidpointImageY,
    displacement: hipMidpointImageY - baselineHipImageY,
  };
}

/**
 * Computes torso inclination (degrees from vertical upright) using the hip-to-shoulder
 * vector. 0° = vertical upright; higher values indicate forward/lateral lean.
 */
export function computeTorsoInclinationDeg(
  frame: PoseFrame,
  options: GeometryOptions = {},
): number | null {
  const minVisibility = options.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const aspectRatio = options.imageAspectRatio ?? 16 / 9;

  const ls = getPoint(frame, POSE_INDEX.LEFT_SHOULDER, minVisibility, aspectRatio);
  const rs = getPoint(frame, POSE_INDEX.RIGHT_SHOULDER, minVisibility, aspectRatio);
  const lh = getPoint(frame, POSE_INDEX.LEFT_HIP, minVisibility, aspectRatio);
  const rh = getPoint(frame, POSE_INDEX.RIGHT_HIP, minVisibility, aspectRatio);

  const shoulderPts = [ls, rs].filter((p): p is NonNullable<typeof p> => p !== null);
  const hipPts = [lh, rh].filter((p): p is NonNullable<typeof p> => p !== null);

  if (shoulderPts.length === 0 || hipPts.length === 0) {
    return null;
  }

  // Ensure consistent coordinate space if only one side has world landmarks.
  const allWorld = [...shoulderPts, ...hipPts].every((p) => p.space === 'world_3d');
  const getVec = (pts: typeof shoulderPts, indices: number[]): Vec3 => {
    if (allWorld) {
      const sum = pts.reduce(
        (acc, p) => ({ x: acc.x + p.point.x, y: acc.y + p.point.y, z: acc.z + p.point.z }),
        { x: 0, y: 0, z: 0 },
      );
      return { x: sum.x / pts.length, y: sum.y / pts.length, z: sum.z / pts.length };
    }
    const validImg = indices
      .map((i) => frame.landmarks[i])
      .filter((lm) => hasSufficientVisibility(lm, minVisibility));
    const sum = validImg.reduce(
      (acc, lm) => ({ x: acc.x + lm.x * aspectRatio, y: acc.y + lm.y, z: 0 }),
      { x: 0, y: 0, z: 0 },
    );
    return { x: sum.x / validImg.length, y: sum.y / validImg.length, z: 0 };
  };

  const shoulderMid = getVec(shoulderPts, [POSE_INDEX.LEFT_SHOULDER, POSE_INDEX.RIGHT_SHOULDER]);
  const hipMid = getVec(hipPts, [POSE_INDEX.LEFT_HIP, POSE_INDEX.RIGHT_HIP]);

  const tx = shoulderMid.x - hipMid.x;
  const ty = shoulderMid.y - hipMid.y;
  const tz = shoulderMid.z - hipMid.z;
  const norm = Math.hypot(tx, ty, tz);
  if (norm <= EPSILON) {
    return null;
  }

  // In both MediaPipe worldLandmarks and image coordinates, +Y points downward, so vertical up is (0, -1, 0).
  const cosUp = Math.max(-1, Math.min(1, -ty / norm));
  return (Math.acos(cosUp) * 180) / Math.PI;
}

/**
 * Estimates knee-over-ankle lateral alignment normalized by hip width when frontal
 * lower-body landmarks are visible.
 */
export function computeKneeAnkleAlignment(
  frame: PoseFrame,
  options: GeometryOptions = {},
): KneeAnkleAlignment {
  const minVisibility = options.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const aspectRatio = options.imageAspectRatio ?? 16 / 9;

  const lh = getPoint(frame, POSE_INDEX.LEFT_HIP, minVisibility, aspectRatio);
  const rh = getPoint(frame, POSE_INDEX.RIGHT_HIP, minVisibility, aspectRatio);
  const lk = getPoint(frame, POSE_INDEX.LEFT_KNEE, minVisibility, aspectRatio);
  const rk = getPoint(frame, POSE_INDEX.RIGHT_KNEE, minVisibility, aspectRatio);
  const la = getPoint(frame, POSE_INDEX.LEFT_ANKLE, minVisibility, aspectRatio);
  const ra = getPoint(frame, POSE_INDEX.RIGHT_ANKLE, minVisibility, aspectRatio);

  const space: LandmarkSpace =
    lh?.space === 'world_3d' &&
    rh?.space === 'world_3d' &&
    lk?.space === 'world_3d' &&
    rk?.space === 'world_3d' &&
    la?.space === 'world_3d' &&
    ra?.space === 'world_3d'
      ? 'world_3d'
      : 'image_2d';

  if (!lh || !rh) {
    return { space, leftOffsetNorm: null, rightOffsetNorm: null, kneeToAnkleWidthRatio: null };
  }

  const hipWidth = Math.abs(lh.point.x - rh.point.x);
  if (hipWidth <= 0.02) {
    // Likely pure side profile where frontal X separation collapses; do not fabricate valgus metrics.
    return { space, leftOffsetNorm: null, rightOffsetNorm: null, kneeToAnkleWidthRatio: null };
  }

  const leftOffsetNorm = lk && la ? Math.abs(lk.point.x - la.point.x) / hipWidth : null;
  const rightOffsetNorm = rk && ra ? Math.abs(rk.point.x - ra.point.x) / hipWidth : null;

  let kneeToAnkleWidthRatio: number | null = null;
  if (lk && rk && la && ra) {
    const kneeWidth = Math.abs(lk.point.x - rk.point.x);
    const ankleWidth = Math.abs(la.point.x - ra.point.x);
    if (ankleWidth > 0.02) {
      kneeToAnkleWidthRatio = kneeWidth / ankleWidth;
    }
  }

  return { space, leftOffsetNorm, rightOffsetNorm, kneeToAnkleWidthRatio };
}

/**
 * Computes the complete Phase 2 joint geometry snapshot for one PoseFrame.
 */
export function computePoseJointMetrics(
  frame: PoseFrame,
  options: GeometryOptions = {},
): PoseJointMetrics {
  const minVisibility = options.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const aspectRatio = options.imageAspectRatio ?? 16 / 9;

  const leftKnee = computeJointTripletAngle(
    frame,
    POSE_INDEX.LEFT_HIP,
    POSE_INDEX.LEFT_KNEE,
    POSE_INDEX.LEFT_ANKLE,
    { minVisibility, imageAspectRatio: aspectRatio },
  );
  const rightKnee = computeJointTripletAngle(
    frame,
    POSE_INDEX.RIGHT_HIP,
    POSE_INDEX.RIGHT_KNEE,
    POSE_INDEX.RIGHT_ANKLE,
    { minVisibility, imageAspectRatio: aspectRatio },
  );

  const leftHipAngleDeg = computeLeftHipAngle(frame, options);
  const rightHipAngleDeg = computeRightHipAngle(frame, options);
  const torsoInclinationDeg = computeTorsoInclinationDeg(frame, options);
  const { hipMidpointImageY, displacement: hipDisplacementImage } = computeHipDisplacement(
    frame,
    options.baselineHipImageY ?? null,
    minVisibility,
  );
  const kneeAnkleAlignment = computeKneeAnkleAlignment(frame, options);

  const space: LandmarkSpace =
    leftKnee.space === 'world_3d' || rightKnee.space === 'world_3d' ? 'world_3d' : 'image_2d';

  return {
    space,
    leftKneeAngleDeg: leftKnee.angleDeg,
    rightKneeAngleDeg: rightKnee.angleDeg,
    leftHipAngleDeg,
    rightHipAngleDeg,
    torsoInclinationDeg,
    hipMidpointImageY,
    hipDisplacementImage,
    kneeAnkleAlignment,
  };
}
