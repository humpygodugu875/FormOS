import type { z } from 'zod';
import {
  RecommendationAnalyticsResponseSchema,
  WorkoutRecommendationSchema,
  type RecommendationAnalytics,
  type RecommendationConfigInput,
  type StoredRecommendationRecord,
  type WorkoutRecommendation,
} from '../../../server/recommendationTypes';
import {
  MAX_ANALYSIS_SESSIONS,
  TrainingProfileSchema,
  type TrainingProfile,
} from '../../../server/trainingProfileTypes';
import {
  defaultRecommendationStorage,
  recordEvaluatedRecommendation,
  transitionRecommendationLifecycle,
  type RecommendationStorageAdapter,
} from '../../services/recommendationStorage';
import {
  defaultWorkoutStorage,
  type StoredWorkoutSession,
  type WorkoutStorageAdapter,
} from '../../services/workoutStorage';

export const TRAINING_PROFILE_ANALYZE_URL = '/api/training-profile/analyze';
export const RECOMMENDATION_EVALUATE_URL = '/api/recommendations/evaluate';
export const RECOMMENDATION_ANALYTICS_URL = '/api/recommendations/analytics';

async function postValidatedJson<TSchema extends z.ZodTypeAny>(params: {
  url: string;
  body: unknown;
  responseSchema: TSchema;
  label: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<z.infer<TSchema>> {
  const fetchFn = params.fetchImpl ?? fetch;
  const response = await fetchFn(params.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify(params.body),
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    if (!response.ok) {
      throw new Error(`${params.label} API returned HTTP ${response.status}.`);
    }
    throw new Error(`${params.label} API returned unreadable JSON.`);
  }

  if (!response.ok) {
    const errObj =
      payload && typeof payload === 'object' ? (payload as { message?: string; error?: string }) : {};
    throw new Error(
      errObj.message || errObj.error || `${params.label} API error (HTTP ${response.status}).`,
    );
  }

  const parsed = params.responseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(
      `Invalid ${params.label} payload received: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`)
        .join('; ')}`,
    );
  }

  return parsed.data;
}

export interface FetchTrainingProfileOptions {
  storage?: WorkoutStorageAdapter;
  fetchImpl?: typeof fetch;
  recentWindowSize?: number;
  referenceNowIso?: string;
  signal?: AbortSignal;
}

/**
 * Retrieves bounded pre-aggregated workout summaries from the active storage adapter
 * without passing unbounded history payloads to the analysis endpoint.
 */
export function loadBoundedTrainingSummaries(
  storage: WorkoutStorageAdapter = defaultWorkoutStorage,
  maxSessions = MAX_ANALYSIS_SESSIONS,
): StoredWorkoutSession[] {
  const safeLimit = Math.max(1, Math.min(MAX_ANALYSIS_SESSIONS, Math.floor(maxSessions)));
  return storage.loadSessions().slice(0, safeLimit);
}

/**
 * Calls the deterministic backend training profile analysis endpoint and validates the response with Zod.
 */
export async function fetchTrainingProfile(
  options: FetchTrainingProfileOptions = {},
): Promise<TrainingProfile> {
  const storage = options.storage ?? defaultWorkoutStorage;
  const sessions = loadBoundedTrainingSummaries(storage, MAX_ANALYSIS_SESSIONS);

  return postValidatedJson({
    url: TRAINING_PROFILE_ANALYZE_URL,
    label: 'Training profile',
    responseSchema: TrainingProfileSchema,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    body: {
      sessions,
      recentWindowSize: options.recentWindowSize ?? 5,
      ...(options.referenceNowIso ? { referenceNowIso: options.referenceNowIso } : {}),
    },
  });
}

export interface FetchWorkoutRecommendationOptions {
  fetchImpl?: typeof fetch;
  config?: RecommendationConfigInput;
  referenceNowIso?: string;
  signal?: AbortSignal;
}

/**
 * Evaluates a conservative workout target recommendation via the backend
 * deterministic recommendation endpoint and validates the response with Zod.
 */
export async function fetchWorkoutRecommendation(
  trainingProfile: TrainingProfile,
  currentTargetReps: number,
  options: FetchWorkoutRecommendationOptions = {},
): Promise<WorkoutRecommendation> {
  return postValidatedJson({
    url: RECOMMENDATION_EVALUATE_URL,
    label: 'Recommendation',
    responseSchema: WorkoutRecommendationSchema,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    body: {
      trainingProfile,
      currentTargetReps,
      ...(options.config ? { config: options.config } : {}),
      ...(options.referenceNowIso ? { referenceNowIso: options.referenceNowIso } : {}),
    },
  });
}

export interface FetchRecommendationAnalyticsOptions {
  recommendationStorage?: RecommendationStorageAdapter;
  workoutStorage?: WorkoutStorageAdapter;
  fetchImpl?: typeof fetch;
  referenceNowIso?: string;
  signal?: AbortSignal;
}

/**
 * Retrieves bounded recommendation lifecycle records and workout sessions, then calls
 * POST /api/recommendations/analytics and validates the deterministic response with Zod.
 */
export async function fetchRecommendationAnalytics(
  options: FetchRecommendationAnalyticsOptions = {},
): Promise<RecommendationAnalytics> {
  const recStorage = options.recommendationStorage ?? defaultRecommendationStorage;
  const workoutStorage = options.workoutStorage ?? defaultWorkoutStorage;

  const records = recStorage.loadRecords().slice(0, 100);
  const sessions = loadBoundedTrainingSummaries(workoutStorage, MAX_ANALYSIS_SESSIONS);

  return postValidatedJson({
    url: RECOMMENDATION_ANALYTICS_URL,
    label: 'Recommendation analytics',
    responseSchema: RecommendationAnalyticsResponseSchema,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    body: {
      records,
      sessions,
      ...(options.referenceNowIso ? { referenceNowIso: options.referenceNowIso } : {}),
    },
  });
}

export interface ReconcileRecommendationOptions {
  profile: TrainingProfile;
  currentTargetReps: number;
  recStorage?: RecommendationStorageAdapter;
  fetchImpl?: typeof fetch;
  referenceNowIso?: string;
  signal?: AbortSignal;
  forceReevaluate?: boolean;
}

export interface ReconcileRecommendationResult {
  activeRecommendation: StoredRecommendationRecord | WorkoutRecommendation;
  records: StoredRecommendationRecord[];
  suppressedDuplicate: boolean;
}

/**
 * Coordinates recommendation evaluation with persistent lifecycle storage:
 * - Suppresses duplicate pending recommendations for unchanged dismissed history.
 * - Preserves existing approved/dismissed records without silently reverting them.
 * - Supersedes older pending recommendations when new workout data arrives.
 */
export async function reconcileRecommendationWithStorage(
  options: ReconcileRecommendationOptions,
): Promise<ReconcileRecommendationResult> {
  const recStorage = options.recStorage ?? defaultRecommendationStorage;
  const existingRecords = recStorage.loadRecords();
  const sessionCount = options.profile.analyzedSessionCount;

  if (!options.forceReevaluate) {
    const existingPending = existingRecords.find(
      (r) =>
        r.recommendationStatus === 'pending_approval' &&
        r.analyzedSessionCount === sessionCount &&
        (r.previousRepTarget === null || r.previousRepTarget === options.currentTargetReps),
    );
    if (existingPending) {
      return {
        activeRecommendation: existingPending,
        records: existingRecords,
        suppressedDuplicate: false,
      };
    }

    const existingDismissed = existingRecords.find(
      (r) =>
        r.recommendationStatus === 'dismissed' && r.analyzedSessionCount === sessionCount,
    );
    if (existingDismissed) {
      return {
        activeRecommendation: existingDismissed,
        records: existingRecords,
        suppressedDuplicate: true,
      };
    }
  }

  const evaluated = await fetchWorkoutRecommendation(
    options.profile,
    options.currentTargetReps,
    {
      fetchImpl: options.fetchImpl,
      referenceNowIso: options.referenceNowIso,
      signal: options.signal,
    },
  );

  // Even on explicit re-evaluation, never duplicate or revive an identical dismissed recommendation.
  const matchingDismissed = existingRecords.find(
    (r) =>
      r.recommendationStatus === 'dismissed' &&
      r.analyzedSessionCount === sessionCount &&
      r.recommendationCategory === evaluated.recommendationCategory &&
      r.suggestedRepTarget === evaluated.suggestedRepTarget,
  );
  if (matchingDismissed) {
    return {
      activeRecommendation: matchingDismissed,
      records: existingRecords,
      suppressedDuplicate: true,
    };
  }

  const matchingApproved = existingRecords.find(
    (r) =>
      r.recommendationStatus === 'approved' &&
      r.analyzedSessionCount === sessionCount &&
      r.recommendationCategory === evaluated.recommendationCategory &&
      r.suggestedRepTarget === evaluated.suggestedRepTarget,
  );
  if (matchingApproved) {
    return {
      activeRecommendation: matchingApproved,
      records: existingRecords,
      suppressedDuplicate: false,
    };
  }

  const saved = recordEvaluatedRecommendation(
    recStorage,
    evaluated,
    sessionCount,
    options.referenceNowIso ?? evaluated.generatedAtIso,
  );

  return {
    activeRecommendation: saved.ok ? saved.record : evaluated,
    records: recStorage.loadRecords(),
    suppressedDuplicate: saved.ok ? saved.alreadyExists : false,
  };
}

export type UILifecycleResolutionResult =
  | {
      ok: true;
      record: StoredRecommendationRecord | WorkoutRecommendation;
      records: StoredRecommendationRecord[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Approves a pending recommendation from the UI: validates target bounds via
 * applyApprovedWorkoutTarget, persists resolutionSource='ui', and preserves workout state.
 */
export function approveRecommendationInUI(params: {
  recommendation: StoredRecommendationRecord | WorkoutRecommendation;
  analyzedSessionCount: number;
  recStorage?: RecommendationStorageAdapter;
  applyApprovedWorkoutTarget: (rec: WorkoutRecommendation) => boolean;
  nowIso?: string;
}): UILifecycleResolutionResult {
  const { recommendation, analyzedSessionCount, applyApprovedWorkoutTarget } = params;
  const recStorage = params.recStorage ?? defaultRecommendationStorage;

  if (recommendation.recommendationStatus !== 'pending_approval') {
    return {
      ok: false,
      error: `Cannot approve recommendation while status is "${recommendation.recommendationStatus}".`,
    };
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  // Ensure record exists in storage before transitioning if panel started before persistence finished.
  recordEvaluatedRecommendation(recStorage, recommendation, analyzedSessionCount, nowIso);

  const transition = transitionRecommendationLifecycle(
    recStorage,
    recommendation.recommendationId,
    'approved',
    'ui',
    nowIso,
  );
  if (!transition.ok) {
    return { ok: false, error: transition.error };
  }

  const applied = applyApprovedWorkoutTarget(recommendation);
  if (!applied) {
    return {
      ok: false,
      error: 'Could not apply recommendation target: validation or approval check failed.',
    };
  }

  return {
    ok: true,
    record: transition.record,
    records: recStorage.loadRecords(),
  };
}

/**
 * Dismisses a pending recommendation from the UI without modifying workout target reps.
 */
export function dismissRecommendationInUI(params: {
  recommendation: StoredRecommendationRecord | WorkoutRecommendation;
  analyzedSessionCount: number;
  recStorage?: RecommendationStorageAdapter;
  bumpRecommendationRevision: () => void;
  nowIso?: string;
}): UILifecycleResolutionResult {
  const { recommendation, analyzedSessionCount, bumpRecommendationRevision } = params;
  const recStorage = params.recStorage ?? defaultRecommendationStorage;

  if (recommendation.recommendationStatus !== 'pending_approval') {
    return {
      ok: false,
      error: `Cannot dismiss recommendation while status is "${recommendation.recommendationStatus}".`,
    };
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  recordEvaluatedRecommendation(recStorage, recommendation, analyzedSessionCount, nowIso);

  const transition = transitionRecommendationLifecycle(
    recStorage,
    recommendation.recommendationId,
    'dismissed',
    'ui',
    nowIso,
  );
  if (!transition.ok) {
    return { ok: false, error: transition.error };
  }

  bumpRecommendationRevision();
  return {
    ok: true,
    record: transition.record,
    records: recStorage.loadRecords(),
  };
}
