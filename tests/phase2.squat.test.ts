import { describe, expect, it } from 'vitest';
import {
  computeAngleDeg,
  computeHipDisplacement,
  computeKneeAnkleAlignment,
  computeLeftHipAngle,
  computeLeftKneeAngle,
  computeRightHipAngle,
  computeRightKneeAngle,
  computeTorsoInclinationDeg,
  POSE_INDEX,
} from '../src/engines/poseGeometry';
import {
  classifySquatDepth,
  computeSquatSessionSummary,
  evaluateFrameFormIssues,
  formatRepTempo,
} from '../src/engines/squatAnalysis';
import { SquatEngine } from '../src/engines/squatEngine';
import type { PoseFrame, PoseLandmark } from '../src/types/contracts';

interface SyntheticPoseParams {
  timestampMs: number;
  kneeAngleDeg?: number;
  leftKneeAngleDeg?: number;
  rightKneeAngleDeg?: number;
  torsoLeanDeg?: number;
  hipDropImage?: number;
  kneeValgusRatio?: number;
  visibility?: number;
  useWorldLandmarks?: boolean;
  trackingOk?: boolean;
}

function makeEmptyLandmarks(visibility = 0.95): PoseLandmark[] {
  return Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility }));
}

/**
 * Generates geometrically exact knee/hip/torso coordinates in 3D world space (or 2D image space)
 * so unit tests drive exact angles through the real geometry pipeline.
 */
function makeSyntheticFrame(params: SyntheticPoseParams): PoseFrame {
  const {
    timestampMs,
    kneeAngleDeg = 172,
    leftKneeAngleDeg = kneeAngleDeg,
    rightKneeAngleDeg = kneeAngleDeg,
    torsoLeanDeg = 10,
    hipDropImage = 0,
    kneeValgusRatio = 1.0,
    visibility = 0.95,
    useWorldLandmarks = true,
    trackingOk = true,
  } = params;

  const landmarks = makeEmptyLandmarks(visibility);
  const worldLandmarks = makeEmptyLandmarks(visibility);

  const buildSide = (
    sideOffsetX: number,
    sideKneeDeg: number,
    hipIdx: number,
    kneeIdx: number,
    ankleIdx: number,
    shoulderIdx: number,
  ) => {
    const thighLen = 0.4;
    const shinLen = 0.4;
    const torsoLen = 0.5;

    // Place hip at y=0, ankle below, knee bent forward (+z in world or -x/forward in 2D)
    // Bend symmetrically around vertical downward vector so interior angle at knee equals sideKneeDeg.
    const halfBendRad = ((180 - sideKneeDeg) / 2) * (Math.PI / 180);
    const hipX = sideOffsetX;
    const hipY = 0;
    const hipZ = 0;

    // In world coordinates (+Y down, +Z away): knee moves forward (-Z) and down (+Y)
    const kneeX = sideOffsetX * kneeValgusRatio;
    const kneeY = hipY + thighLen * Math.cos(halfBendRad);
    const kneeZ = hipZ - thighLen * Math.sin(halfBendRad);

    const ankleX = sideOffsetX;
    const ankleY = kneeY + shinLen * Math.cos(halfBendRad);
    const ankleZ = kneeZ + shinLen * Math.sin(halfBendRad);

    const leanRad = (torsoLeanDeg * Math.PI) / 180;
    const shoulderX = sideOffsetX;
    const shoulderY = hipY - torsoLen * Math.cos(leanRad);
    const shoulderZ = hipZ - torsoLen * Math.sin(leanRad);

    worldLandmarks[hipIdx] = { x: hipX, y: hipY, z: hipZ, visibility };
    worldLandmarks[kneeIdx] = { x: kneeX, y: kneeY, z: kneeZ, visibility };
    worldLandmarks[ankleIdx] = { x: ankleX, y: ankleY, z: ankleZ, visibility };
    worldLandmarks[shoulderIdx] = { x: shoulderX, y: shoulderY, z: shoulderZ, visibility };

    // Corresponding normalized image coordinates (for visibility + hipDropImage + 2D fallback)
    const imgScaleX = 0.25;
    const imgBaseHipY = 0.48 + hipDropImage;
    landmarks[hipIdx] = {
      x: 0.5 + hipX * imgScaleX,
      y: imgBaseHipY,
      z: 0,
      visibility,
    };
    landmarks[kneeIdx] = {
      x: 0.5 + kneeX * imgScaleX + thighLen * Math.sin(halfBendRad) * 0.2,
      y: imgBaseHipY + thighLen * Math.cos(halfBendRad) * 0.35,
      z: 0,
      visibility,
    };
    landmarks[ankleIdx] = {
      x: 0.5 + ankleX * imgScaleX,
      y: imgBaseHipY + (thighLen + shinLen) * Math.cos(halfBendRad) * 0.35,
      z: 0,
      visibility,
    };
    landmarks[shoulderIdx] = {
      x: 0.5 + shoulderX * imgScaleX + torsoLen * Math.sin(leanRad) * 0.2,
      y: imgBaseHipY - torsoLen * Math.cos(leanRad) * 0.35,
      z: 0,
      visibility,
    };
  };

  buildSide(
    -0.15,
    leftKneeAngleDeg,
    POSE_INDEX.LEFT_HIP,
    POSE_INDEX.LEFT_KNEE,
    POSE_INDEX.LEFT_ANKLE,
    POSE_INDEX.LEFT_SHOULDER,
  );
  buildSide(
    0.15,
    rightKneeAngleDeg,
    POSE_INDEX.RIGHT_HIP,
    POSE_INDEX.RIGHT_KNEE,
    POSE_INDEX.RIGHT_ANKLE,
    POSE_INDEX.RIGHT_SHOULDER,
  );

  return {
    timestampMs,
    landmarks,
    worldLandmarks: useWorldLandmarks ? worldLandmarks : undefined,
    trackingOk,
    inferenceMs: 10,
    fps: 30,
  };
}

function calibrateStanding(engine: SquatEngine, startMs = 0): number {
  let t = startMs;
  for (let i = 0; i < 4; i++) {
    t += 100;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 172, hipDropImage: 0 }));
  }
  return t;
}

describe('Phase 2 joint angle and geometry calculations', () => {
  it('computes exact 90°, 180°, and 60° angles in 3D space', () => {
    expect(computeAngleDeg({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })).toBeCloseTo(90, 5);
    expect(computeAngleDeg({ x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 })).toBeCloseTo(180, 5);
    expect(
      computeAngleDeg({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0.5, y: Math.sqrt(3) / 2, z: 0 }),
    ).toBeCloseTo(60, 4);
  });

  it('returns null safely for zero-length, NaN, or low-visibility landmarks', () => {
    expect(computeAngleDeg({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })).toBeNull();
    expect(computeAngleDeg({ x: Number.NaN, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })).toBeNull();

    const occludedFrame = makeSyntheticFrame({ timestampMs: 100, kneeAngleDeg: 95, visibility: 0.1 });
    expect(computeLeftKneeAngle(occludedFrame)).toBeNull();
    expect(computeRightKneeAngle(occludedFrame)).toBeNull();
    expect(computeLeftHipAngle(occludedFrame)).toBeNull();
    expect(computeRightHipAngle(occludedFrame)).toBeNull();
    expect(computeTorsoInclinationDeg(occludedFrame)).toBeNull();
  });

  it('computes knee, hip, torso inclination, hip displacement, and alignment from world landmarks and falls back to 2D', () => {
    const frame3d = makeSyntheticFrame({
      timestampMs: 200,
      leftKneeAngleDeg: 92,
      rightKneeAngleDeg: 96,
      torsoLeanDeg: 28,
      hipDropImage: 0.15,
    });

    expect(computeLeftKneeAngle(frame3d)!).toBeCloseTo(92, 0);
    expect(computeRightKneeAngle(frame3d)!).toBeCloseTo(96, 0);
    expect(computeLeftHipAngle(frame3d)).not.toBeNull();
    expect(computeRightHipAngle(frame3d)).not.toBeNull();
    expect(computeTorsoInclinationDeg(frame3d)!).toBeCloseTo(28, 0);
    expect(computeHipDisplacement(frame3d, 0.48).displacement!).toBeCloseTo(0.15, 4);
    expect(computeKneeAnkleAlignment(frame3d).kneeToAnkleWidthRatio!).toBeCloseTo(1.0, 2);

    const frame2d = makeSyntheticFrame({
      timestampMs: 300,
      kneeAngleDeg: 100,
      useWorldLandmarks: false,
    });
    expect(computeLeftKneeAngle(frame2d)).not.toBeNull();
    expect(computeTorsoInclinationDeg(frame2d)).not.toBeNull();
  });
});

describe('Phase 2 squat state machine, rep counting, and edge cases', () => {
  it('transitions through idle -> standing -> descending -> bottom -> ascending -> rep_completed -> standing', () => {
    // smoothingAlpha=1 for exact step predictability in state-transition unit test
    const engine = new SquatEngine({ smoothingAlpha: 1, cooldownMs: 400, minRepDurationMs: 600 });

    const statesSeen = new Set<string>();
    let t = calibrateStanding(engine, 0);
    statesSeen.add(engine.getSnapshot(t).state); // standing

    const sequence = [
      { dt: 200, angle: 140, drop: 0.04 }, // descending
      { dt: 200, angle: 100, drop: 0.14 }, // bottom
      { dt: 300, angle: 95, drop: 0.15 },  // pause in bottom
      { dt: 200, angle: 130, drop: 0.08 }, // ascending
      { dt: 200, angle: 168, drop: 0.0 },  // rep_completed
    ];

    for (const step of sequence) {
      t += step.dt;
      const snap = engine.processFrame(
        makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: step.angle, hipDropImage: step.drop }),
      );
      statesSeen.add(snap.state);
    }

    expect(Array.from(statesSeen)).toEqual(
      expect.arrayContaining(['standing', 'descending', 'bottom', 'ascending', 'rep_completed']),
    );
    expect(engine.getSnapshot(t).validReps).toBe(1);
    expect(engine.getSnapshot(t).latestTempo?.totalMs).toBeGreaterThanOrEqual(700);

    // After cooldown while standing, returns to standing without duplicate count
    t += 500;
    const afterCooldown = engine.processFrame(
      makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 172, hipDropImage: 0 }),
    );
    expect(afterCooldown.state).toBe('standing');
    expect(afterCooldown.validReps).toBe(1);
  });

  it('prevents duplicate rep counting during cooldown or standing jitter', () => {
    const engine = new SquatEngine({ smoothingAlpha: 1, cooldownMs: 600, minRepDurationMs: 500 });
    let t = calibrateStanding(engine, 0);

    // Complete 1st rep
    t += 300;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 140, hipDropImage: 0.04 }));
    t += 300;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 95, hipDropImage: 0.15 }));
    t += 200;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 130, hipDropImage: 0.08 }));
    t += 200;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 168, hipDropImage: 0 }));
    expect(engine.getSnapshot(t).validReps).toBe(1);

    // Attempt immediate bounce inside cooldown window (100ms later)
    t += 100;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 140, hipDropImage: 0.04 }));
    t += 100;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 172, hipDropImage: 0 }));
    expect(engine.getSnapshot(t).validReps).toBe(1);
  });

  it('rejects bounces shorter than minRepDurationMs without counting', () => {
    const engine = new SquatEngine({ smoothingAlpha: 1, minRepDurationMs: 800, cooldownMs: 200 });
    let t = calibrateStanding(engine, 0);

    t += 100;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 140, hipDropImage: 0.05 }));
    t += 100;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 100, hipDropImage: 0.12 }));
    t += 100;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 130, hipDropImage: 0.07 }));
    t += 100;
    const snap = engine.processFrame(
      makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 170, hipDropImage: 0 }),
    );
    expect(snap.validReps).toBe(0);
    expect(snap.state).toBe('standing');
  });

  it('detects incomplete squats without incrementing validReps and emits feedback', () => {
    const engine = new SquatEngine({ smoothingAlpha: 1, requiredBottomKneeAngleDeg: 115 });
    let t = calibrateStanding(engine, 0);

    t += 300;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 142, hipDropImage: 0.03 }));
    t += 300;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 130, hipDropImage: 0.04 }));
    t += 300;
    const snap = engine.processFrame(
      makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 170, hipDropImage: 0 }),
    );

    expect(snap.validReps).toBe(0);
    expect(snap.incompleteReps).toBe(1);
    expect(snap.feedbackHistory.some((f) => f.code === 'incomplete_depth')).toBe(true);
  });

  it('handles temporary tracking loss gracefully and resets safely when user leaves the frame', () => {
    const engine = new SquatEngine({
      smoothingAlpha: 1,
      temporaryTrackingGraceMs: 500,
      minRepDurationMs: 600,
    });
    let t = calibrateStanding(engine, 0);

    // Start descending
    t += 300;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 140, hipDropImage: 0.04 }));
    t += 300;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 98, hipDropImage: 0.15 }));

    // Temporary tracking glitch (200ms < 500ms grace)
    t += 200;
    const glitchSnap = engine.processFrame(
      makeSyntheticFrame({ timestampMs: t, trackingOk: false }),
    );
    expect(glitchSnap.trackingPaused).toBe(true);
    expect(glitchSnap.state).toBe('bottom');

    // Recover and complete rep
    t += 200;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 130, hipDropImage: 0.08 }));
    t += 300;
    const doneSnap = engine.processFrame(
      makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 170, hipDropImage: 0 }),
    );
    expect(doneSnap.validReps).toBe(1);

    // Now start a new rep, then leave frame for > 500ms -> resets cleanly to idle
    t += 600;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 172, hipDropImage: 0 }));
    t += 200;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 140, hipDropImage: 0.04 }));
    t += 200;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, trackingOk: false }));
    t += 600;
    const resetSnap = engine.processFrame(
      makeSyntheticFrame({ timestampMs: t, trackingOk: false }),
    );
    expect(resetSnap.state).toBe('idle');
    expect(resetSnap.validReps).toBe(1);
    expect(resetSnap.feedbackHistory.some((f) => f.code === 'unstable_tracking')).toBe(true);
  });
});

describe('Phase 2 depth, tempo, form feedback, and session summary', () => {
  it('classifies Shallow, Moderate, and Deep squats deterministically', () => {
    expect(classifySquatDepth(115, 0.06)).toBe('Shallow');
    expect(classifySquatDepth(98, 0.12)).toBe('Moderate');
    expect(classifySquatDepth(78, 0.2)).toBe('Deep');
    // Insufficient hip drop caps depth at Shallow
    expect(classifySquatDepth(80, 0.01)).toBe('Shallow');
  });

  it('formats repetition tempo notation and durations accurately', () => {
    const tempo = formatRepTempo(2800, 1100, 1900);
    expect(tempo.descentMs).toBe(2800);
    expect(tempo.bottomPauseMs).toBe(1100);
    expect(tempo.ascentMs).toBe(1900);
    expect(tempo.totalMs).toBe(5800);
    expect(tempo.notation).toBe('3-1-2');
  });

  it('detects excessive torso lean, asymmetry, and knee alignment deviations with actionable cues', () => {
    const badFrame = makeSyntheticFrame({
      timestampMs: 500,
      leftKneeAngleDeg: 95,
      rightKneeAngleDeg: 120,
      torsoLeanDeg: 55,
      kneeValgusRatio: 0.65,
    });
    const metrics = {
      space: 'world_3d' as const,
      leftKneeAngleDeg: computeLeftKneeAngle(badFrame),
      rightKneeAngleDeg: computeRightKneeAngle(badFrame),
      leftHipAngleDeg: computeLeftHipAngle(badFrame),
      rightHipAngleDeg: computeRightHipAngle(badFrame),
      torsoInclinationDeg: computeTorsoInclinationDeg(badFrame),
      hipMidpointImageY: 0.5,
      hipDisplacementImage: 0.12,
      kneeAnkleAlignment: computeKneeAnkleAlignment(badFrame),
    };

    const issues = evaluateFrameFormIssues({ metrics, timestampMs: 500 });
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('excessive_torso_lean');
    expect(codes).toContain('left_right_asymmetry');
    expect(codes).toContain('knee_alignment_deviation');
    for (const issue of issues) {
      expect(issue.measurement.length).toBeGreaterThan(0);
      expect(issue.correction.length).toBeGreaterThan(0);
    }
  });

  it('computes accurate workout session summary statistics', () => {
    const engine = new SquatEngine({ smoothingAlpha: 1, cooldownMs: 300, minRepDurationMs: 600 });
    let t = calibrateStanding(engine, 0);

    // 1 valid deep rep (2s descent, 1s pause, 1s ascent -> 2-1-1)
    t += 2000;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 140, hipDropImage: 0.05 }));
    t += 1000;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 80, hipDropImage: 0.2 }));
    t += 1000;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 125, hipDropImage: 0.09 }));
    t += 1000;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 170, hipDropImage: 0 }));

    // 1 incomplete rep
    t += 400;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 170, hipDropImage: 0 }));
    t += 300;
    engine.processFrame(makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 138, hipDropImage: 0.03 }));
    t += 300;
    const snap = engine.processFrame(
      makeSyntheticFrame({ timestampMs: t, kneeAngleDeg: 172, hipDropImage: 0 }),
    );

    const summary = computeSquatSessionSummary(snap, 12500);
    expect(summary.totalRepetitions).toBe(2);
    expect(summary.validRepetitions).toBe(1);
    expect(summary.incompleteRepetitions).toBe(1);
    expect(summary.averageDepth).toBe('Deep');
    expect(summary.averageTempoNotation).toBe('1-1-1');
    expect(summary.feedbackFrequency.incomplete_depth).toBe(1);
    expect(summary.sessionDurationSec).toBeCloseTo(12.5, 1);
  });
});
