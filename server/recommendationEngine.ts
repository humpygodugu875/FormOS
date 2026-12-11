import { z } from 'zod';
import {
  RecommendationConfigSchema,
  WorkoutRecommendationSchema,
  type RecommendationCategory,
  type RecommendationConfidence,
  type RecommendationConfig,
  type RecommendationConfigInput,
  type WorkoutRecommendation,
} from './recommendationTypes.js';
import { TrainingProfileSchema, type TrainingProfile } from './trainingProfileTypes.js';

const CurrentTargetSchema = z.number().int().min(1).max(100);

function confidenceRank(c: RecommendationConfidence): number {
  switch (c) {
    case 'low':
      return 1;
    case 'moderate':
      return 2;
    case 'high':
      return 3;
  }
}

function buildRecommendationId(
  category: RecommendationCategory,
  suggestedRepTarget: number,
  sessionsCount: number,
  generatedAtIso: string,
): string {
  return `rec-squat-${category}-t${suggestedRepTarget}-s${sessionsCount}-${generatedAtIso}`;
}

/**
 * Pure, deterministic Adaptive Workout Recommendation Decision Engine (Phase 3D.2.1).
 * Consumes a validated Phase 3D.1 TrainingProfile and returns a conservative recommendation
 * that requires explicit user approval and never mutates workout state or history.
 */
export function generateWorkoutRecommendation(
  rawProfile: TrainingProfile,
  currentTargetReps: number,
  rawConfig?: RecommendationConfigInput,
  nowIso: string = new Date().toISOString(),
): WorkoutRecommendation {
  const trainingProfile = TrainingProfileSchema.parse(rawProfile);
  const validCurrentTarget = CurrentTargetSchema.parse(currentTargetReps);
  const config: RecommendationConfig = RecommendationConfigSchema.parse(rawConfig ?? {});

  const parsedNow = Date.parse(nowIso);
  if (Number.isNaN(parsedNow)) {
    throw new Error('nowIso must be a valid ISO-8601 timestamp string.');
  }
  const generatedAtIso = new Date(parsedNow).toISOString();

  const sessionsCount = trainingProfile.overview.totalCompletedWorkouts;
  const warnings: string[] = [];

  if (validCurrentTarget > config.maxSafeRepTarget) {
    warnings.push(
      `Current target (${validCurrentTarget}) exceeds the configured safe ceiling (${config.maxSafeRepTarget}); recommendation is capped within safe limits.`,
    );
  }

  const clampedCurrentTarget = Math.min(
    config.maxSafeRepTarget,
    Math.max(config.minSafeRepTarget, validCurrentTarget),
  );

  // 1. New user with zero workout history -> beginner starting suggestion
  if (sessionsCount === 0 || trainingProfile.dataCompleteness === 'empty') {
    const suggested = Math.min(config.maxSafeRepTarget, config.beginnerStartingReps);
    warnings.push(
      'Starting target suggestion only — no completed sessions exist to establish a personal baseline.',
    );

    return WorkoutRecommendationSchema.parse({
      recommendationId: buildRecommendationId(
        'beginner_starting_point',
        suggested,
        sessionsCount,
        generatedAtIso,
      ),
      generatedAtIso,
      workoutType: 'squat',
      recommendationCategory: 'beginner_starting_point',
      suggestedRepTarget: suggested,
      previousRepTarget: validCurrentTarget,
      confidence: 'low',
      dataCompleteness: trainingProfile.dataCompleteness,
      rationale: `No completed workout sessions have been recorded yet. Start with a conservative baseline of ${suggested} repetitions before adapting targets.`,
      supportingEvidence: {
        completed_workouts: 0,
        beginner_default_reps: suggested,
        max_safe_target: config.maxSafeRepTarget,
      },
      warnings,
      requiresUserApproval: true,
      recommendationStatus: 'pending_approval',
    });
  }

  // 2. Insufficient history (< minSessionsForProgression) -> stay conservative
  if (sessionsCount < config.minSessionsForProgression) {
    const suggested = Math.min(clampedCurrentTarget, config.beginnerStartingReps);
    warnings.push(
      `Only ${sessionsCount} session(s) recorded; at least ${config.minSessionsForProgression} completed sessions are needed before considering progression.`,
    );

    return WorkoutRecommendationSchema.parse({
      recommendationId: buildRecommendationId(
        'insufficient_data',
        suggested,
        sessionsCount,
        generatedAtIso,
      ),
      generatedAtIso,
      workoutType: 'squat',
      recommendationCategory: 'insufficient_data',
      suggestedRepTarget: suggested,
      previousRepTarget: validCurrentTarget,
      confidence: 'low',
      dataCompleteness: trainingProfile.dataCompleteness,
      rationale: `Only ${sessionsCount} completed session(s) are recorded. Holding at a conservative ${suggested}-rep target until ${config.minSessionsForProgression} sessions establish a reliable trend.`,
      supportingEvidence: {
        completed_workouts: sessionsCount,
        minimum_sessions_required: config.minSessionsForProgression,
        recent_avg_reps: trainingProfile.recentPerformance.averageValidReps,
      },
      warnings,
      requiresUserApproval: true,
      recommendationStatus: 'pending_approval',
    });
  }

  const repsTrend = trainingProfile.performanceTrends.repetitionsTrend;
  const depthTrend = trainingProfile.performanceTrends.depthTrend;
  const formTrend = trainingProfile.performanceTrends.formQualityTrend;
  const frequency = trainingProfile.frequency;

  const isRepsDeclining = repsTrend.direction === 'declining';
  const isFormRegressing =
    formTrend.direction === 'declining' ||
    (formTrend.delta !== null && formTrend.delta >= config.formRegressionDeltaThreshold);
  const isDepthDeclining = depthTrend.direction === 'declining';

  const isHighFrequency =
    frequency.workoutsLast7Days >= config.highFrequencyMaxWorkouts ||
    (frequency.averageDaysBetweenWorkouts !== null &&
      frequency.averageDaysBetweenWorkouts <= config.minAverageSessionGapDays &&
      frequency.workoutsLast7Days >= 3);

  const formMeasuredReliable =
    formTrend.direction === 'stable' || formTrend.direction === 'improving';
  const depthMissing = depthTrend.direction === 'insufficient_data';
  const formMissing = formTrend.direction === 'insufficient_data';

  if (formMissing) {
    warnings.push(
      'Form-quality trend history is unavailable or incomplete; progression is withheld until reliable form data exists.',
    );
  }
  if (depthMissing) {
    warnings.push(
      'Squat depth history is incomplete for a trend; depth estimates are treated cautiously.',
    );
  }

  const derivedConfidence: RecommendationConfidence =
    sessionsCount >= 5 && formTrend.sampleCount >= 3 && repsTrend.direction !== 'insufficient_data'
      ? 'high'
      : repsTrend.direction !== 'insufficient_data' && (!config.requireFormQualityForProgression || !formMissing)
        ? 'moderate'
        : 'low';

  const evidenceBase = {
    completed_workouts: sessionsCount,
    repetitions_trend: repsTrend.direction,
    baseline_avg_reps: repsTrend.baselineAvg,
    recent_avg_reps: repsTrend.recentAvg,
    form_quality_trend: formTrend.direction,
    recent_form_issue_rate: formTrend.recentIssueRatePerRep,
    depth_trend: depthTrend.direction,
    workouts_last_7_days: frequency.workoutsLast7Days,
    avg_days_between_workouts: frequency.averageDaysBetweenWorkouts,
    consistency_status: frequency.consistencyStatus,
  };

  // 3. Sustained decline or recorded form deterioration -> reduced target
  if (
    isRepsDeclining ||
    isFormRegressing ||
    (isDepthDeclining && repsTrend.direction !== 'improving')
  ) {
    const suggested = Math.max(
      config.minSafeRepTarget,
      clampedCurrentTarget - config.reductionStepReps,
    );

    if (isFormRegressing) {
      warnings.push(
        `Recorded form feedback alerts increased (${formTrend.baselineIssueRatePerRep ?? 'n/a'} → ${formTrend.recentIssueRatePerRep ?? 'n/a'} per rep), blocking target increases.`,
      );
    }
    if (isHighFrequency) {
      warnings.push(
        `Scheduling notice: ${frequency.workoutsLast7Days} workouts logged in the last ${config.highFrequencyWindowDays} days; extra spacing between sessions may help scheduling sustainability.`,
      );
    }

    const reasonParts: string[] = [];
    if (isRepsDeclining) {
      reasonParts.push(
        `recent average valid reps declined (${repsTrend.baselineAvg} → ${repsTrend.recentAvg})`,
      );
    }
    if (isFormRegressing) {
      reasonParts.push(
        `recorded form alerts per rep increased (${formTrend.baselineIssueRatePerRep} → ${formTrend.recentIssueRatePerRep})`,
      );
    }
    if (isDepthDeclining && reasonParts.length === 0) {
      reasonParts.push(
        `estimated squat depth score declined (${depthTrend.baselineAvg} → ${depthTrend.recentAvg})`,
      );
    }

    return WorkoutRecommendationSchema.parse({
      recommendationId: buildRecommendationId(
        'reduced_target',
        suggested,
        sessionsCount,
        generatedAtIso,
      ),
      generatedAtIso,
      workoutType: 'squat',
      recommendationCategory: 'reduced_target',
      suggestedRepTarget: suggested,
      previousRepTarget: validCurrentTarget,
      confidence: derivedConfidence === 'low' ? 'moderate' : derivedConfidence,
      dataCompleteness: trainingProfile.dataCompleteness,
      rationale: `Recommend a conservative reduction to ${suggested} reps because ${reasonParts.join(' and ')}.`,
      supportingEvidence: evidenceBase,
      warnings,
      requiresUserApproval: true,
      recommendationStatus: 'pending_approval',
    });
  }

  // 4. High-frequency closely spaced sessions -> scheduling recovery consideration
  if (isHighFrequency) {
    const suggested = clampedCurrentTarget;
    warnings.push(
      'Scheduling consideration only (not a medical or physiological readiness assessment): recent workouts are closely spaced.',
    );

    return WorkoutRecommendationSchema.parse({
      recommendationId: buildRecommendationId(
        'recovery_consideration',
        suggested,
        sessionsCount,
        generatedAtIso,
      ),
      generatedAtIso,
      workoutType: 'squat',
      recommendationCategory: 'recovery_consideration',
      suggestedRepTarget: suggested,
      previousRepTarget: validCurrentTarget,
      confidence: derivedConfidence,
      dataCompleteness: trainingProfile.dataCompleteness,
      rationale: `You recorded ${frequency.workoutsLast7Days} workouts in the last 7 days with an average spacing of ${frequency.averageDaysBetweenWorkouts ?? 'n/a'} days. Consider a rest day or keeping the target at ${suggested} reps rather than progressing today.`,
      supportingEvidence: evidenceBase,
      warnings,
      requiresUserApproval: true,
      recommendationStatus: 'pending_approval',
    });
  }

  // 5. Eligible progression checks
  const meetsFormCondition = !config.requireFormQualityForProgression || formMeasuredReliable;
  const meetsConfidence =
    confidenceRank(derivedConfidence) >= confidenceRank(config.requiredConfidenceForProgression);
  const meetsRepImprovement = repsTrend.direction === 'improving';

  if (meetsRepImprovement && meetsFormCondition && meetsConfidence) {
    if (clampedCurrentTarget >= config.maxSafeRepTarget) {
      warnings.push(
        `Configured maximum safe rep target (${config.maxSafeRepTarget}) has been reached; holding steady rather than increasing further.`,
      );
      return WorkoutRecommendationSchema.parse({
        recommendationId: buildRecommendationId(
          'maintenance',
          config.maxSafeRepTarget,
          sessionsCount,
          generatedAtIso,
        ),
        generatedAtIso,
        workoutType: 'squat',
        recommendationCategory: 'maintenance',
        suggestedRepTarget: config.maxSafeRepTarget,
        previousRepTarget: validCurrentTarget,
        confidence: derivedConfidence,
        dataCompleteness: trainingProfile.dataCompleteness,
        rationale: `Repetition output improved (${repsTrend.baselineAvg} → ${repsTrend.recentAvg}), and form remained ${formTrend.direction}, so maintain the configured safety ceiling of ${config.maxSafeRepTarget} repetitions.`,
        supportingEvidence: evidenceBase,
        warnings,
        requiresUserApproval: true,
        recommendationStatus: 'pending_approval',
      });
    }

    const suggested = Math.min(
      config.maxSafeRepTarget,
      clampedCurrentTarget + config.progressionIncrementReps,
    );

    return WorkoutRecommendationSchema.parse({
      recommendationId: buildRecommendationId(
        'progression',
        suggested,
        sessionsCount,
        generatedAtIso,
      ),
      generatedAtIso,
      workoutType: 'squat',
      recommendationCategory: 'progression',
      suggestedRepTarget: suggested,
      previousRepTarget: validCurrentTarget,
      confidence: derivedConfidence,
      dataCompleteness: trainingProfile.dataCompleteness,
      rationale: `Sustained repetition improvement (${repsTrend.baselineAvg} → ${repsTrend.recentAvg} valid reps) with ${formTrend.direction} form quality supports a conservative +${suggested - clampedCurrentTarget} rep progression to ${suggested} repetitions.`,
      supportingEvidence: evidenceBase,
      warnings,
      requiresUserApproval: true,
      recommendationStatus: 'pending_approval',
    });
  }

  // 6. Maintenance (stable performance or incomplete supporting evidence blocking progression)
  if (meetsRepImprovement && !meetsFormCondition) {
    warnings.push(
      'Repetition counts improved, but missing form-quality measurements block automatic progression.',
    );
  } else if (meetsRepImprovement && !meetsConfidence) {
    warnings.push(
      `Trend confidence (${derivedConfidence}) is below the configured ${config.requiredConfidenceForProgression} threshold for progression.`,
    );
  }

  return WorkoutRecommendationSchema.parse({
    recommendationId: buildRecommendationId(
      'maintenance',
      clampedCurrentTarget,
      sessionsCount,
      generatedAtIso,
    ),
    generatedAtIso,
    workoutType: 'squat',
    recommendationCategory: 'maintenance',
    suggestedRepTarget: clampedCurrentTarget,
    previousRepTarget: validCurrentTarget,
    confidence: derivedConfidence,
    dataCompleteness: trainingProfile.dataCompleteness,
    rationale:
      repsTrend.direction === 'stable'
        ? `Recent repetition performance is steady (${repsTrend.baselineAvg} → ${repsTrend.recentAvg} valid reps). Maintain your ${clampedCurrentTarget}-rep target while building consistency.`
        : `Maintain your conservative ${clampedCurrentTarget}-rep target until complete repetition and form-quality metrics support progression.`,
    supportingEvidence: evidenceBase,
    warnings,
    requiresUserApproval: true,
    recommendationStatus: 'pending_approval',
  });
}

/**
 * Transitions a pending recommendation safely to approved or dismissed.
 * Enforces explicit approval and prevents re-applying already resolved recommendations.
 */
export function resolveRecommendationDecision(
  recommendation: WorkoutRecommendation,
  decision: 'approve' | 'dismiss',
): { ok: true; updated: WorkoutRecommendation } | { ok: false; error: string } {
  const parsed = WorkoutRecommendationSchema.safeParse(recommendation);
  if (!parsed.success) {
    return { ok: false, error: 'Invalid recommendation object.' };
  }
  if (!parsed.data.requiresUserApproval) {
    return { ok: false, error: 'Recommendation must require explicit user approval.' };
  }
  if (parsed.data.recommendationStatus !== 'pending_approval') {
    return {
      ok: false,
      error: `Recommendation is already "${parsed.data.recommendationStatus}" and cannot be re-applied.`,
    };
  }
  return {
    ok: true,
    updated: {
      ...parsed.data,
      recommendationStatus: decision === 'approve' ? 'approved' : 'dismissed',
    },
  };
}
