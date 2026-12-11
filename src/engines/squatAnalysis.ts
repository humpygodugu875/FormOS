import type { PoseJointMetrics } from './poseGeometry';
import {
  DEFAULT_SQUAT_CONFIG,
  type FormFeedbackEvent,
  type FormIssueCode,
  type RepTempo,
  type SquatConfig,
  type SquatDepthClass,
  type SquatLiveSnapshot,
  type SquatSessionSummary,
} from './squatTypes';

/**
 * Classifies squat depth from peak flexion knee angle (and optional hip drop).
 * Note: single-camera depth estimates are approximate, not clinical goniometry.
 */
export function classifySquatDepth(
  minKneeAngleDeg: number,
  hipDisplacementImage: number | null,
  config: SquatConfig = DEFAULT_SQUAT_CONFIG,
): SquatDepthClass {
  // Require minimum downward hip displacement when hip displacement is available
  // so seated/occluded knee bends without hip drop are not over-classified as Deep.
  const hipDropOk =
    hipDisplacementImage === null || hipDisplacementImage >= config.minHipDisplacementForDepth;

  if (minKneeAngleDeg <= config.deepThresholdDeg && hipDropOk) {
    return 'Deep';
  }
  if (minKneeAngleDeg <= config.moderateThresholdDeg && hipDropOk) {
    return 'Moderate';
  }
  return 'Shallow';
}

/**
 * Computes deterministic phase durations and a human-readable D-P-A tempo string (e.g. "3-1-2").
 */
export function formatRepTempo(
  descentMs: number,
  bottomPauseMs: number,
  ascentMs: number,
): RepTempo {
  const safeDescentMs = Math.max(0, Math.round(descentMs));
  const safePauseMs = Math.max(0, Math.round(bottomPauseMs));
  const safeAscentMs = Math.max(0, Math.round(ascentMs));
  const totalMs = safeDescentMs + safePauseMs + safeAscentMs;

  const descentSec = Math.max(1, Math.round(safeDescentMs / 1000));
  const pauseSec = Math.round(safePauseMs / 1000);
  const ascentSec = Math.max(1, Math.round(safeAscentMs / 1000));

  return {
    descentMs: safeDescentMs,
    bottomPauseMs: safePauseMs,
    ascentMs: safeAscentMs,
    totalMs,
    notation: `${descentSec}-${pauseSec}-${ascentSec}`,
  };
}

/**
 * Evaluates frame-level form checks with explicit measurements and non-diagnostic cues.
 */
export function evaluateFrameFormIssues(params: {
  metrics: PoseJointMetrics;
  timestampMs: number;
  config?: SquatConfig;
}): Omit<FormFeedbackEvent, 'id' | 'repNumber'>[] {
  const { metrics, timestampMs, config = DEFAULT_SQUAT_CONFIG } = params;
  const issues: Omit<FormFeedbackEvent, 'id' | 'repNumber'>[] = [];

  if (
    metrics.torsoInclinationDeg !== null &&
    metrics.torsoInclinationDeg > config.maxTorsoInclinationDeg
  ) {
    const lean = Math.round(metrics.torsoInclinationDeg);
    issues.push({
      code: 'excessive_torso_lean',
      issue: 'Excessive forward torso inclination',
      measurement: `Torso lean ${lean}° (target <= ${config.maxTorsoInclinationDeg}°)`,
      severity: lean > config.maxTorsoInclinationDeg + 12 ? 'error' : 'warning',
      correction: 'Keep your chest lifted and brace your core before descending.',
      timestampMs,
    });
  }

  if (metrics.leftKneeAngleDeg !== null && metrics.rightKneeAngleDeg !== null) {
    const diff = Math.abs(metrics.leftKneeAngleDeg - metrics.rightKneeAngleDeg);
    if (diff > config.maxKneeAsymmetryDeg) {
      issues.push({
        code: 'left_right_asymmetry',
        issue: 'Left/right knee asymmetry',
        measurement: `Knee angle difference ${Math.round(diff)}° (L ${Math.round(metrics.leftKneeAngleDeg)}° vs R ${Math.round(metrics.rightKneeAngleDeg)}°)`,
        severity: diff > config.maxKneeAsymmetryDeg + 10 ? 'error' : 'warning',
        correction: 'Distribute weight evenly across both feet as you bend and stand.',
        timestampMs,
      });
    }
  }

  const align = metrics.kneeAnkleAlignment;
  const ratioLow =
    align.kneeToAnkleWidthRatio !== null &&
    align.kneeToAnkleWidthRatio < config.minKneeToAnkleWidthRatio;
  const leftOffsetHigh =
    align.leftOffsetNorm !== null && align.leftOffsetNorm > config.maxKneeAnkleOffsetNorm;
  const rightOffsetHigh =
    align.rightOffsetNorm !== null && align.rightOffsetNorm > config.maxKneeAnkleOffsetNorm;

  if (ratioLow || leftOffsetHigh || rightOffsetHigh) {
    const detail = ratioLow
      ? `Knee-to-ankle width ratio ${align.kneeToAnkleWidthRatio!.toFixed(2)} (target >= ${config.minKneeToAnkleWidthRatio.toFixed(2)})`
      : `Lateral knee-ankle offset ${Math.max(align.leftOffsetNorm ?? 0, align.rightOffsetNorm ?? 0).toFixed(2)} hip-widths`;
    issues.push({
      code: 'knee_alignment_deviation',
      issue: 'Knee alignment deviation',
      measurement: detail,
      severity: 'warning',
      correction: 'Track your knees smoothly in line with your toes without letting them cave inward.',
      timestampMs,
    });
  }

  return issues;
}

/**
 * Computes an in-memory Phase 2 workout session summary from observed rep and feedback records.
 */
export function computeSquatSessionSummary(
  snapshot: Pick<
    SquatLiveSnapshot,
    'validReps' | 'incompleteReps' | 'completedReps' | 'feedbackHistory'
  >,
  sessionDurationMs: number,
): SquatSessionSummary {
  const feedbackFrequency: Record<FormIssueCode, number> = {
    excessive_torso_lean: 0,
    knee_alignment_deviation: 0,
    left_right_asymmetry: 0,
    incomplete_depth: 0,
    unstable_tracking: 0,
  };

  for (const event of snapshot.feedbackHistory) {
    feedbackFrequency[event.code] += 1;
  }

  const reps = snapshot.completedReps;
  let averageTempoNotation: string | null = null;
  let averageRepDurationSec: number | null = null;
  let averageDepth: SquatDepthClass | null = null;

  if (reps.length > 0) {
    const sumD = reps.reduce((acc, r) => acc + r.tempo.descentMs, 0) / reps.length;
    const sumP = reps.reduce((acc, r) => acc + r.tempo.bottomPauseMs, 0) / reps.length;
    const sumA = reps.reduce((acc, r) => acc + r.tempo.ascentMs, 0) / reps.length;
    const avgTempo = formatRepTempo(sumD, sumP, sumA);
    averageTempoNotation = avgTempo.notation;
    averageRepDurationSec = Number((avgTempo.totalMs / 1000).toFixed(2));

    const meanMinKnee =
      reps.reduce((acc, r) => acc + r.minKneeAngleDeg, 0) / reps.length;
    const validHipDrops = reps
      .map((r) => r.maxHipDisplacement)
      .filter((v): v is number => v !== null);
    const meanHipDrop =
      validHipDrops.length > 0
        ? validHipDrops.reduce((acc, v) => acc + v, 0) / validHipDrops.length
        : null;
    averageDepth = classifySquatDepth(meanMinKnee, meanHipDrop);
  }

  return {
    totalRepetitions: snapshot.validReps + snapshot.incompleteReps,
    validRepetitions: snapshot.validReps,
    incompleteRepetitions: snapshot.incompleteReps,
    averageTempoNotation,
    averageRepDurationSec,
    averageDepth,
    feedbackFrequency,
    sessionDurationSec: Math.max(0, Number((sessionDurationMs / 1000).toFixed(1))),
  };
}
