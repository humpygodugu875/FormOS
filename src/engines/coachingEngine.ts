import type { CompletedSquatRep } from './squatTypes';
import {
  CoachingConfigSchema,
  DEFAULT_COACHING_CONFIG,
  type CoachingCategory,
  type CoachingConfig,
  type CoachingDecisionEvent,
  type CoachingEvaluationInput,
  type CoachingEventType,
  type CoachingSessionStats,
  type CoachingSeverity,
  type CoachingTrendSummary,
  type FeedbackFrequency,
} from './coachingTypes';

interface CandidateEvent {
  type: CoachingEventType;
  category: CoachingCategory;
  severity: CoachingSeverity;
  priority: number;
  message: string;
  measuredValue: number | string | null;
  repNumber: number | null;
  dedupKey: string;
  trendKind?: 'improvement' | 'deterioration';
  milestoneValue?: number;
}

const SEVERITY_RANK: Record<CoachingSeverity, number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

const FREQUENCY_MULTIPLIER: Record<FeedbackFrequency, number> = {
  low: 1.5,
  balanced: 1.0,
  high: 0.6,
};

export function validateCoachingConfig(
  overrides: Partial<CoachingConfig> = {},
): CoachingConfig {
  const merged: CoachingConfig = {
    ...DEFAULT_COACHING_CONFIG,
    ...overrides,
    cooldownsMs: {
      ...DEFAULT_COACHING_CONFIG.cooldownsMs,
      ...overrides.cooldownsMs,
    },
    improvementThreshold: {
      ...DEFAULT_COACHING_CONFIG.improvementThreshold,
      ...overrides.improvementThreshold,
    },
    deteriorationThreshold: {
      ...DEFAULT_COACHING_CONFIG.deteriorationThreshold,
      ...overrides.deteriorationThreshold,
    },
    milestones: overrides.milestones
      ? [...overrides.milestones].sort((a, b) => a - b)
      : [...DEFAULT_COACHING_CONFIG.milestones],
  };

  return CoachingConfigSchema.parse(merged);
}

/**
 * Computes coefficient of variation (stdDev / mean) across valid finite rep durations.
 * Returns null if fewer than 2 valid durations exist.
 */
export function computeTempoConsistencyCv(reps: CompletedSquatRep[]): number | null {
  const durations = reps
    .map((r) => r.tempo.totalMs)
    .filter((ms) => typeof ms === 'number' && Number.isFinite(ms) && ms > 0);

  if (durations.length < 2) {
    return null;
  }

  const mean = durations.reduce((acc, v) => acc + v, 0) / durations.length;
  if (mean <= 0) {
    return null;
  }

  const variance =
    durations.reduce((acc, v) => acc + (v - mean) ** 2, 0) / durations.length;
  return Math.sqrt(variance) / mean;
}

function meanOfNonNull(values: Array<number | null | undefined>): number | null {
  const valid = values.filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  if (valid.length === 0) {
    return null;
  }
  return valid.reduce((acc, v) => acc + v, 0) / valid.length;
}

/**
 * Compares the most recent rolling window of completed reps against the prior window
 * to detect genuine improvement or repeated deterioration without confusing null with zero.
 * Expects reps ordered newest-first (matching SquatLiveSnapshot.completedReps).
 */
export function analyzePerformanceTrend(
  completedRepsNewestFirst: CompletedSquatRep[],
  config: CoachingConfig,
): CoachingTrendSummary {
  const w = config.repetitionWindow;
  if (completedRepsNewestFirst.length < w * 2) {
    return { improvedMetric: null, deteriorated: false, deteriorationReason: null };
  }

  const recent = completedRepsNewestFirst.slice(0, w);
  const previous = completedRepsNewestFirst.slice(w, w * 2);

  // Check deterioration first (e.g., rising torso lean or rising asymmetry)
  const recentTorso = meanOfNonNull(recent.map((r) => r.maxTorsoInclinationDeg));
  const prevTorso = meanOfNonNull(previous.map((r) => r.maxTorsoInclinationDeg));
  if (
    recentTorso !== null &&
    prevTorso !== null &&
    recentTorso - prevTorso >= config.deteriorationThreshold.torsoLeanDeg &&
    recentTorso > config.torsoLeanThresholdDeg
  ) {
    return {
      improvedMetric: null,
      deteriorated: true,
      deteriorationReason: `Average torso lean increased from ${Math.round(prevTorso)}° to ${Math.round(recentTorso)}°`,
    };
  }

  const recentAsym = meanOfNonNull(recent.map((r) => r.maxAsymmetryDeg));
  const prevAsym = meanOfNonNull(previous.map((r) => r.maxAsymmetryDeg));
  if (
    recentAsym !== null &&
    prevAsym !== null &&
    recentAsym - prevAsym >= config.deteriorationThreshold.asymmetryDeg &&
    recentAsym > config.asymmetryThresholdDeg
  ) {
    return {
      improvedMetric: null,
      deteriorated: true,
      deteriorationReason: `Left/right knee asymmetry increased from ${Math.round(prevAsym)}° to ${Math.round(recentAsym)}°`,
    };
  }

  // Check genuine improvements (requires valid comparable measurements in both windows)
  const recentDepthKnee = meanOfNonNull(recent.map((r) => r.minKneeAngleDeg));
  const prevDepthKnee = meanOfNonNull(previous.map((r) => r.minKneeAngleDeg));
  if (
    recentDepthKnee !== null &&
    prevDepthKnee !== null &&
    prevDepthKnee - recentDepthKnee >= config.improvementThreshold.kneeAngleDeg
  ) {
    return { improvedMetric: 'depth', deteriorated: false, deteriorationReason: null };
  }

  if (
    recentTorso !== null &&
    prevTorso !== null &&
    prevTorso - recentTorso >= config.improvementThreshold.torsoLeanDeg
  ) {
    return { improvedMetric: 'torso_lean', deteriorated: false, deteriorationReason: null };
  }

  if (
    recentAsym !== null &&
    prevAsym !== null &&
    prevAsym - recentAsym >= config.improvementThreshold.asymmetryDeg
  ) {
    return { improvedMetric: 'asymmetry', deteriorated: false, deteriorationReason: null };
  }

  const recentCv = computeTempoConsistencyCv(recent);
  const prevCv = computeTempoConsistencyCv(previous);
  if (
    recentCv !== null &&
    prevCv !== null &&
    prevCv - recentCv >= config.improvementThreshold.tempoCvDelta
  ) {
    return {
      improvedMetric: 'tempo_consistency',
      deteriorated: false,
      deteriorationReason: null,
    };
  }

  return { improvedMetric: null, deteriorated: false, deteriorationReason: null };
}

/**
 * Deterministic, event-driven coaching decision engine independent of Gemini and React.
 */
export class CoachingDecisionEngine {
  private config: CoachingConfig;
  private activeSessionId: string | null = null;
  private eventSeq = 0;

  private lastEmittedAtMs = new Map<CoachingEventType, number>();
  private lastEmittedSeverity = new Map<CoachingEventType, CoachingSeverity>();
  private emittedDedupKeys = new Set<string>();
  private emittedMilestones = new Set<number>();

  private lastSeenValidReps = 0;
  private lastSeenIncompleteReps = 0;
  private incompleteBurstCount = 0;
  private inUnstableTrackingEpisode = false;
  private problematicMetricHistory = new Set<'depth' | 'torso_lean' | 'asymmetry' | 'tempo'>();

  private stats: CoachingSessionStats = {
    totalEvents: 0,
    correctionsCount: 0,
    reinforcementsCount: 0,
    milestonesCount: 0,
    improvementsDetected: 0,
    deteriorationsDetected: 0,
  };

  constructor(config: Partial<CoachingConfig> = {}) {
    this.config = validateCoachingConfig(config);
  }

  getConfig(): CoachingConfig {
    return this.config;
  }

  updateConfig(partial: Partial<CoachingConfig>): CoachingConfig {
    this.config = validateCoachingConfig({ ...this.config, ...partial });
    return this.config;
  }

  getStats(): CoachingSessionStats {
    return { ...this.stats };
  }

  resetSession(sessionId: string | null = null): void {
    this.activeSessionId = sessionId;
    this.eventSeq = 0;
    this.lastEmittedAtMs.clear();
    this.lastEmittedSeverity.clear();
    this.emittedDedupKeys.clear();
    this.emittedMilestones.clear();
    this.lastSeenValidReps = 0;
    this.lastSeenIncompleteReps = 0;
    this.incompleteBurstCount = 0;
    this.inUnstableTrackingEpisode = false;
    this.problematicMetricHistory.clear();
    this.stats = {
      totalEvents: 0,
      correctionsCount: 0,
      reinforcementsCount: 0,
      milestonesCount: 0,
      improvementsDetected: 0,
      deteriorationsDetected: 0,
    };
  }

  private getEffectiveCooldownMs(type: CoachingEventType): number {
    return Math.round(
      this.config.cooldownsMs[type] * FREQUENCY_MULTIPLIER[this.config.feedbackFrequency],
    );
  }

  private isEligible(candidate: CandidateEvent, timestampMs: number): boolean {
    if (this.emittedDedupKeys.has(candidate.dedupKey)) {
      return false;
    }

    const lastAt = this.lastEmittedAtMs.get(candidate.type);
    if (lastAt === undefined) {
      return true;
    }

    const effectiveCooldown = this.getEffectiveCooldownMs(candidate.type);
    if (timestampMs - lastAt >= effectiveCooldown) {
      return true;
    }

    // Allow severity escalation (e.g., warning -> critical) to bypass ordinary cooldown.
    const prevSeverity = this.lastEmittedSeverity.get(candidate.type) ?? 'info';
    return SEVERITY_RANK[candidate.severity] > SEVERITY_RANK[prevSeverity];
  }

  private commitCandidate(
    candidate: CandidateEvent,
    sessionId: string,
    timestampMs: number,
    confidence: number | null,
  ): CoachingDecisionEvent {
    this.lastEmittedAtMs.set(candidate.type, timestampMs);
    this.lastEmittedSeverity.set(candidate.type, candidate.severity);
    this.emittedDedupKeys.add(candidate.dedupKey);

    if (candidate.milestoneValue !== undefined) {
      this.emittedMilestones.add(candidate.milestoneValue);
    }

    this.stats.totalEvents += 1;
    if (
      candidate.type === 'shallow_depth' ||
      candidate.type === 'excessive_torso_lean' ||
      candidate.type === 'knee_alignment' ||
      candidate.type === 'movement_asymmetry' ||
      candidate.type === 'incomplete_repetition' ||
      candidate.type === 'inconsistent_tempo'
    ) {
      this.stats.correctionsCount += 1;
    } else if (candidate.type === 'positive_reinforcement') {
      this.stats.reinforcementsCount += 1;
    } else if (candidate.type === 'workout_milestone') {
      this.stats.milestonesCount += 1;
    }

    if (candidate.trendKind === 'improvement') {
      this.stats.improvementsDetected += 1;
    } else if (candidate.trendKind === 'deterioration') {
      this.stats.deteriorationsDetected += 1;
    }

    return {
      id: `coach-${sessionId}-${++this.eventSeq}`,
      type: candidate.type,
      category: candidate.category,
      severity: candidate.severity,
      priority: candidate.priority,
      timestampMs,
      message: candidate.message,
      measuredValue: candidate.measuredValue,
      confidence,
      repNumber: candidate.repNumber,
      sessionId,
    };
  }

  evaluate(input: CoachingEvaluationInput): CoachingDecisionEvent | null {
    if (!this.config.enabled) {
      return null;
    }

    // Lifecycle gate: operate only during an active workout with a valid session ID.
    if (!input.sessionId || input.workoutStatus !== 'active') {
      return null;
    }

    if (input.sessionId !== this.activeSessionId) {
      this.resetSession(input.sessionId);
    }

    const { timestampMs, squatSnapshot, trackingStatus, confidence, kneeAlignment } = input;
    const validConfidence =
      confidence !== null && Number.isFinite(confidence)
        ? Math.min(1, Math.max(0, Number(confidence.toFixed(2))))
        : null;

    const lowConfidence =
      validConfidence !== null && validConfidence < this.config.minConfidence;
    const trackingUnreliable =
      trackingStatus !== 'tracking' || squatSnapshot.trackingPaused || lowConfidence;

    // Priority 1: Tracking reliability (suppresses unreliable form evaluations)
    if (trackingUnreliable) {
      if (!this.inUnstableTrackingEpisode) {
        this.inUnstableTrackingEpisode = true;
        const candidate: CandidateEvent = {
          type: 'unstable_tracking',
          category: 'tracking',
          severity: 'warning',
          priority: 1,
          message: lowConfidence
            ? 'Pose visibility is low. Step into clearer lighting so your full body stays tracked.'
            : 'Pose tracking was interrupted. Step back into full camera view before continuing.',
          measuredValue: validConfidence,
          repNumber: null,
          dedupKey: `unstable-${Math.floor(timestampMs / Math.max(1, this.getEffectiveCooldownMs('unstable_tracking')))}`,
        };
        if (this.isEligible(candidate, timestampMs)) {
          return this.commitCandidate(candidate, input.sessionId, timestampMs, validConfidence);
        }
      }
      return null;
    }

    // Tracking recovered
    this.inUnstableTrackingEpisode = false;

    const candidates: CandidateEvent[] = [];
    const newValidRepCompleted = squatSnapshot.validReps > this.lastSeenValidReps;
    const newIncompleteRep = squatSnapshot.incompleteReps > this.lastSeenIncompleteReps;
    const latestRep = squatSnapshot.completedReps[0] ?? null;
    const activeRepNum = latestRep?.repNumber ?? (squatSnapshot.validReps > 0 ? squatSnapshot.validReps : null);

    // Track incomplete repetition bursts
    if (newIncompleteRep) {
      this.incompleteBurstCount += squatSnapshot.incompleteReps - this.lastSeenIncompleteReps;
      this.lastSeenIncompleteReps = squatSnapshot.incompleteReps;
    }
    if (newValidRepCompleted) {
      this.incompleteBurstCount = 0;
      this.lastSeenValidReps = squatSnapshot.validReps;
    }

    // Priority 2A: Incomplete repetition
    if (newIncompleteRep) {
      candidates.push({
        type: 'incomplete_repetition',
        category: 'form_correction',
        severity: 'warning',
        priority: 2,
        message: 'That squat stopped short of target depth. Lower slightly deeper before standing back up.',
        measuredValue: squatSnapshot.incompleteReps,
        repNumber: squatSnapshot.validReps + 1,
        dedupKey: `incomplete-${squatSnapshot.incompleteReps}`,
      });
    }

    // Priority 2B: Excessive torso inclination (only when angle is actually measured)
    const liveTorso = squatSnapshot.torsoInclinationDeg;
    const inActivePhase =
      squatSnapshot.state === 'descending' ||
      squatSnapshot.state === 'bottom' ||
      squatSnapshot.state === 'ascending';

    const measuredTorso =
      inActivePhase && liveTorso !== null && Number.isFinite(liveTorso)
        ? liveTorso
        : newValidRepCompleted &&
            latestRep?.maxTorsoInclinationDeg !== null &&
            latestRep?.maxTorsoInclinationDeg !== undefined &&
            Number.isFinite(latestRep.maxTorsoInclinationDeg)
          ? latestRep.maxTorsoInclinationDeg
          : null;

    if (measuredTorso !== null && measuredTorso > this.config.torsoLeanThresholdDeg) {
      this.problematicMetricHistory.add('torso_lean');
      const severity: CoachingSeverity =
        measuredTorso > this.config.torsoLeanThresholdDeg + 12 ? 'critical' : 'warning';
      candidates.push({
        type: 'excessive_torso_lean',
        category: 'form_correction',
        severity,
        priority: 2,
        message: 'Your torso is leaning forward too far. Keep your chest up and brace your core.',
        measuredValue: Number(measuredTorso.toFixed(1)),
        repNumber: newValidRepCompleted ? squatSnapshot.validReps : squatSnapshot.validReps + 1,
        dedupKey: `torso-${severity}-${Math.floor(timestampMs / Math.max(1, this.getEffectiveCooldownMs('excessive_torso_lean')))}`,
      });
    }

    // Priority 2C: Knee alignment (never invented from side-profile when fields are null)
    if (inActivePhase && kneeAlignment) {
      const ratio = kneeAlignment.kneeToAnkleWidthRatio;
      const maxOffset =
        kneeAlignment.leftOffsetNorm !== null || kneeAlignment.rightOffsetNorm !== null
          ? Math.max(kneeAlignment.leftOffsetNorm ?? 0, kneeAlignment.rightOffsetNorm ?? 0)
          : null;

      const ratioInvalid =
        ratio !== null && Number.isFinite(ratio) && ratio < this.config.minKneeToAnkleWidthRatio;
      const offsetInvalid =
        maxOffset !== null &&
        Number.isFinite(maxOffset) &&
        maxOffset > this.config.maxKneeAnkleOffsetNorm;

      if (ratioInvalid || offsetInvalid) {
        const severity: CoachingSeverity =
          ratio !== null && ratio < this.config.minKneeToAnkleWidthRatio - 0.12
            ? 'critical'
            : 'warning';
        candidates.push({
          type: 'knee_alignment',
          category: 'form_correction',
          severity,
          priority: 2,
          message: 'Keep your knees tracking in line with your toes rather than drifting inward.',
          measuredValue: ratio !== null ? Number(ratio.toFixed(2)) : Number(maxOffset!.toFixed(2)),
          repNumber: squatSnapshot.validReps + 1,
          dedupKey: `knee-align-${severity}-${Math.floor(timestampMs / Math.max(1, this.getEffectiveCooldownMs('knee_alignment')))}`,
        });
      }
    } else if (inActivePhase && kneeAlignment === undefined) {
      const alignIssue = squatSnapshot.liveFeedback.find(
        (f) => f.code === 'knee_alignment_deviation',
      );
      if (alignIssue) {
        candidates.push({
          type: 'knee_alignment',
          category: 'form_correction',
          severity: alignIssue.severity === 'error' ? 'critical' : 'warning',
          priority: 2,
          message: alignIssue.correction,
          measuredValue: alignIssue.measurement,
          repNumber: squatSnapshot.validReps + 1,
          dedupKey: `knee-align-fb-${alignIssue.id}`,
        });
      }
    }

    // Priority 2D: Left/right asymmetry (requires BOTH knees reliably measured)
    const leftKnee = squatSnapshot.leftKneeAngleDeg;
    const rightKnee = squatSnapshot.rightKneeAngleDeg;
    const liveAsymDiff =
      inActivePhase &&
      leftKnee !== null &&
      rightKnee !== null &&
      Number.isFinite(leftKnee) &&
      Number.isFinite(rightKnee)
        ? Math.abs(leftKnee - rightKnee)
        : null;
    const repAsymDiff =
      newValidRepCompleted &&
      latestRep?.maxAsymmetryDeg !== null &&
      latestRep?.maxAsymmetryDeg !== undefined &&
      Number.isFinite(latestRep.maxAsymmetryDeg)
        ? latestRep.maxAsymmetryDeg
        : null;
    const measuredAsym = liveAsymDiff ?? repAsymDiff;

    if (measuredAsym !== null && measuredAsym > this.config.asymmetryThresholdDeg) {
      this.problematicMetricHistory.add('asymmetry');
      const severity: CoachingSeverity =
        measuredAsym > this.config.asymmetryThresholdDeg + 10 ? 'critical' : 'warning';
      candidates.push({
        type: 'movement_asymmetry',
        category: 'form_correction',
        severity,
        priority: 2,
        message: 'Weight looks uneven between sides. Distribute pressure evenly across both feet.',
        measuredValue: Number(measuredAsym.toFixed(1)),
        repNumber: newValidRepCompleted ? squatSnapshot.validReps : squatSnapshot.validReps + 1,
        dedupKey: `asym-${severity}-${Math.floor(timestampMs / Math.max(1, this.getEffectiveCooldownMs('movement_asymmetry')))}`,
      });
    }

    // Priority 3A: Repeated shallow depth across consecutive valid reps
    if (newValidRepCompleted && squatSnapshot.completedReps.length >= this.config.consecutiveShallowThreshold) {
      let consecutiveShallow = 0;
      for (const rep of squatSnapshot.completedReps) {
        if (rep.depth === 'Shallow') {
          consecutiveShallow += 1;
        } else {
          break;
        }
      }
      if (consecutiveShallow >= this.config.consecutiveShallowThreshold && latestRep) {
        this.problematicMetricHistory.add('depth');
        candidates.push({
          type: 'shallow_depth',
          category: 'technique_trend',
          severity: 'warning',
          priority: 3,
          message:
            'Your last few squats were shallow. Try lowering slightly deeper within a comfortable range.',
          measuredValue: consecutiveShallow,
          repNumber: latestRep.repNumber,
          dedupKey: `shallow-streak-${latestRep.repNumber}`,
        });
      }
    }

    // Priority 3B: Repeated deterioration / recovery suggestion
    const trend = analyzePerformanceTrend(squatSnapshot.completedReps, this.config);
    if (
      (newValidRepCompleted && trend.deteriorated) ||
      (newIncompleteRep &&
        this.incompleteBurstCount >= this.config.deteriorationThreshold.incompleteRepsInWindow)
    ) {
      const reason =
        trend.deteriorationReason ??
        `${this.incompleteBurstCount} consecutive incomplete squat attempts`;
      candidates.push({
        type: 'recovery_suggestion',
        category: 'recovery',
        severity: 'warning',
        priority: 3,
        message: `Form consistency is dipping (${reason}). Consider pausing briefly to catch your breath.`,
        measuredValue: reason,
        repNumber: activeRepNum,
        dedupKey: `recovery-${squatSnapshot.validReps}-${squatSnapshot.incompleteReps}`,
        trendKind: 'deterioration',
      });
    }

    // Priority 4: Tempo inconsistency across rolling window
    if (
      newValidRepCompleted &&
      squatSnapshot.completedReps.length >= Math.max(3, this.config.repetitionWindow)
    ) {
      const windowReps = squatSnapshot.completedReps.slice(0, this.config.repetitionWindow);
      const tempoCv = computeTempoConsistencyCv(windowReps);
      if (tempoCv !== null && tempoCv >= this.config.tempoInconsistencyCvThreshold && latestRep) {
        this.problematicMetricHistory.add('tempo');
        candidates.push({
          type: 'inconsistent_tempo',
          category: 'tempo',
          severity: 'info',
          priority: 4,
          message:
            'Your repetition tempo varied noticeably. Aim for a steady, controlled descent and ascent.',
          measuredValue: Number(tempoCv.toFixed(2)),
          repNumber: latestRep.repNumber,
          dedupKey: `tempo-cv-${latestRep.repNumber}`,
        });
      }
    }

    // Priority 5: Positive reinforcement (improvement or clean rep)
    if (newValidRepCompleted && latestRep) {
      if (trend.improvedMetric !== null) {
        const label =
          trend.improvedMetric === 'depth'
            ? 'squat depth improved'
            : trend.improvedMetric === 'torso_lean'
              ? 'torso control improved'
              : trend.improvedMetric === 'asymmetry'
                ? 'left/right balance improved'
                : 'tempo consistency improved';
        candidates.push({
          type: 'positive_reinforcement',
          category: 'reinforcement',
          severity: 'info',
          priority: 5,
          message: `Nice adjustment — your ${label} compared to your earlier reps.`,
          measuredValue: trend.improvedMetric,
          repNumber: latestRep.repNumber,
          dedupKey: `reinforce-improve-${latestRep.repNumber}`,
          trendKind: 'improvement',
        });
      } else if (
        latestRep.feedbackIssues.length === 0 &&
        (latestRep.depth === 'Moderate' || latestRep.depth === 'Deep')
      ) {
        candidates.push({
          type: 'positive_reinforcement',
          category: 'reinforcement',
          severity: 'info',
          priority: 5,
          message: `Great rep with ${latestRep.depth.toLowerCase()} depth and clean control.`,
          measuredValue: latestRep.minKneeAngleDeg,
          repNumber: latestRep.repNumber,
          dedupKey: `reinforce-clean-${latestRep.repNumber}`,
        });
      }
    }

    // Priority 6: Milestone encouragement (emitted once per milestone per session)
    const reachedMilestone = [...this.config.milestones]
      .sort((a, b) => b - a)
      .find((m) => squatSnapshot.validReps >= m && !this.emittedMilestones.has(m));

    if (reachedMilestone !== undefined) {
      candidates.push({
        type: 'workout_milestone',
        category: 'milestone',
        severity: 'info',
        priority: 6,
        message: `Milestone reached: ${reachedMilestone} valid squat repetitions completed in this session!`,
        measuredValue: reachedMilestone,
        repNumber: squatSnapshot.validReps,
        dedupKey: `milestone-${reachedMilestone}`,
        milestoneValue: reachedMilestone,
      });
    }

    if (candidates.length === 0) {
      return null;
    }

    // Deterministic sorting: lowest priority number first, then highest severity.
    candidates.sort((a, b) => {
      if (a.priority !== b.priority) {
        return a.priority - b.priority;
      }
      return SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    });

    for (const candidate of candidates) {
      if (this.isEligible(candidate, timestampMs)) {
        return this.commitCandidate(candidate, input.sessionId, timestampMs, validConfidence);
      }
    }

    return null;
  }
}
