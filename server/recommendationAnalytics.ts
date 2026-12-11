import {
  MAX_RECOMMENDATION_RECORDS,
  RecommendationAnalyticsSchema,
  RecommendationCategorySchema,
  RecommendationStatusSchema,
  ResolutionSourceSchema,
  type CategoryAnalyticsEntry,
  type DecisionTrend,
  type EffectivenessIndicator,
  type RecommendationAnalytics,
  type RecommendationCategory,
  type RecommendationHistoryEntry,
  type StoredRecommendationRecord,
  type TimeWindowAnalytics,
} from './recommendationTypes.js';
import {
  normalizeSessionHistory,
  type NormalizedWorkoutSession,
} from './trainingProfileRepository.js';

const DAY_MS = 86_400_000;
const ALL_CATEGORIES: readonly RecommendationCategory[] = RecommendationCategorySchema.options;

interface NormalizedRecRecord {
  recommendationId: string;
  generatedAtIso: string;
  generatedAtMs: number;
  recommendationCategory: RecommendationCategory;
  suggestedRepTarget: number;
  /** Positive previous target if recorded; null when missing, null, or 0. */
  previousRepTarget: number | null;
  targetDelta: number | null;
  recommendationStatus: StoredRecommendationRecord['recommendationStatus'];
  resolvedAtIso: string | null;
  resolvedAtMs: number | null;
  resolutionSource: StoredRecommendationRecord['resolutionSource'];
}

function roundTo(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function mean(values: readonly number[]): number {
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function normalizeRecommendationRecords(rawRecords: readonly unknown[]): {
  records: NormalizedRecRecord[];
  droppedCount: number;
} {
  const seenIds = new Set<string>();
  const normalized: NormalizedRecRecord[] = [];
  let droppedCount = 0;

  for (const item of rawRecords) {
    if (!item || typeof item !== 'object') {
      droppedCount += 1;
      continue;
    }
    const r = item as Record<string, unknown>;
    if (
      typeof r.recommendationId !== 'string' ||
      !r.recommendationId.trim() ||
      seenIds.has(r.recommendationId)
    ) {
      droppedCount += 1;
      continue;
    }

    const catParsed = RecommendationCategorySchema.safeParse(r.recommendationCategory);
    const statusParsed = RecommendationStatusSchema.safeParse(r.recommendationStatus);
    if (!catParsed.success || !statusParsed.success) {
      droppedCount += 1;
      continue;
    }

    if (
      typeof r.suggestedRepTarget !== 'number' ||
      !Number.isInteger(r.suggestedRepTarget) ||
      r.suggestedRepTarget < 1 ||
      r.suggestedRepTarget > 100
    ) {
      droppedCount += 1;
      continue;
    }

    if (typeof r.generatedAtIso !== 'string') {
      droppedCount += 1;
      continue;
    }
    const generatedAtMs = Date.parse(r.generatedAtIso);
    if (Number.isNaN(generatedAtMs)) {
      droppedCount += 1;
      continue;
    }

    // Zero or invalid previousRepTarget is treated strictly as unavailable (null), never as 0.
    const previousRepTarget =
      typeof r.previousRepTarget === 'number' &&
      Number.isInteger(r.previousRepTarget) &&
      r.previousRepTarget > 0 &&
      r.previousRepTarget <= 100
        ? r.previousRepTarget
        : null;

    let resolvedAtIso: string | null = null;
    let resolvedAtMs: number | null = null;
    if (typeof r.resolvedAtIso === 'string' && r.resolvedAtIso.trim()) {
      const parsedResolved = Date.parse(r.resolvedAtIso);
      if (!Number.isNaN(parsedResolved)) {
        resolvedAtMs = parsedResolved;
        resolvedAtIso = new Date(parsedResolved).toISOString();
      }
    }

    const sourceParsed = ResolutionSourceSchema.nullable().safeParse(r.resolutionSource ?? null);
    const resolutionSource = sourceParsed.success ? sourceParsed.data : null;

    seenIds.add(r.recommendationId);
    normalized.push({
      recommendationId: r.recommendationId,
      generatedAtIso: new Date(generatedAtMs).toISOString(),
      generatedAtMs,
      recommendationCategory: catParsed.data,
      suggestedRepTarget: r.suggestedRepTarget,
      previousRepTarget,
      targetDelta: previousRepTarget !== null ? r.suggestedRepTarget - previousRepTarget : null,
      recommendationStatus: statusParsed.data,
      resolvedAtIso,
      resolvedAtMs,
      resolutionSource,
    });
  }

  // Chronological oldest -> newest for deterministic ordering & streak math.
  normalized.sort(
    (a, b) => a.generatedAtMs - b.generatedAtMs || a.recommendationId.localeCompare(b.recommendationId),
  );
  const bounded =
    normalized.length > MAX_RECOMMENDATION_RECORDS
      ? normalized.slice(normalized.length - MAX_RECOMMENDATION_RECORDS)
      : normalized;

  return { records: bounded, droppedCount };
}

function summarizeWindow(records: readonly NormalizedRecRecord[]): TimeWindowAnalytics {
  let approvedCount = 0;
  let dismissedCount = 0;
  let supersededCount = 0;
  let pendingCount = 0;

  for (const r of records) {
    if (r.recommendationStatus === 'approved') approvedCount += 1;
    else if (r.recommendationStatus === 'dismissed') dismissedCount += 1;
    else if (r.recommendationStatus === 'superseded') supersededCount += 1;
    else if (r.recommendationStatus === 'pending_approval') pendingCount += 1;
  }

  const resolvedCount = approvedCount + dismissedCount;
  const acceptanceRate = resolvedCount > 0 ? roundTo(approvedCount / resolvedCount, 3) : null;
  const dismissalRate = resolvedCount > 0 ? roundTo(dismissedCount / resolvedCount, 3) : null;

  return {
    totalEvaluated: records.length,
    approvedCount,
    dismissedCount,
    supersededCount,
    pendingCount,
    resolvedCount,
    acceptanceRate,
    dismissalRate,
  };
}

function computeDecisionTrend(records: readonly NormalizedRecRecord[]): DecisionTrend {
  const resolved = records.filter(
    (r) => r.recommendationStatus === 'approved' || r.recommendationStatus === 'dismissed',
  );
  if (resolved.length < 4) {
    return {
      direction: 'insufficient_data',
      recentAcceptanceRate: null,
      baselineAcceptanceRate: null,
      reason: `At least 4 explicit approve/dismiss decisions are needed to establish an acceptance trend (currently ${resolved.length}).`,
    };
  }

  const recentCount = Math.ceil(resolved.length / 2);
  const baseline = resolved.slice(0, resolved.length - recentCount);
  const recent = resolved.slice(resolved.length - recentCount);

  const baselineRate = roundTo(
    baseline.filter((r) => r.recommendationStatus === 'approved').length / baseline.length,
    3,
  );
  const recentRate = roundTo(
    recent.filter((r) => r.recommendationStatus === 'approved').length / recent.length,
    3,
  );
  const diff = recentRate - baselineRate;

  let direction: DecisionTrend['direction'] = 'stable';
  let reason = `User approval rate remained steady (${Math.round(recentRate * 100)}%).`;
  if (diff >= 0.15) {
    direction = 'increasing_acceptance';
    reason = `User approval rate increased from ${Math.round(baselineRate * 100)}% to ${Math.round(recentRate * 100)}%.`;
  } else if (diff <= -0.15) {
    direction = 'increasing_dismissal';
    reason = `User approval rate declined from ${Math.round(baselineRate * 100)}% to ${Math.round(recentRate * 100)}% as more suggestions were dismissed.`;
  }

  return {
    direction,
    recentAcceptanceRate: recentRate,
    baselineAcceptanceRate: baselineRate,
    reason,
  };
}

function computeEffectiveness(
  records: readonly NormalizedRecRecord[],
  sessions: readonly NormalizedWorkoutSession[],
): EffectivenessIndicator {
  const approvedWithTimestamps = records.filter(
    (r) => r.recommendationStatus === 'approved',
  );

  if (approvedWithTimestamps.length === 0 || sessions.length === 0) {
    return {
      status: 'insufficient_evidence',
      observedApprovedCount: 0,
      subsequentWorkoutsAnalyzed: 0,
      approvedTargetMetRate: null,
      averagePostApprovalReps: null,
      averagePreApprovalReps: null,
      repDeltaAssociation: null,
      summary:
        'Insufficient subsequent workout evidence to report post-recommendation associations.',
    };
  }

  let observedApprovedCount = 0;
  let totalSubsequentWorkouts = 0;
  let targetMetCount = 0;
  const postReps: number[] = [];
  const preReps: number[] = [];

  for (let i = 0; i < approvedWithTimestamps.length; i += 1) {
    const rec = approvedWithTimestamps[i];
    const decisionMs = rec.resolvedAtMs ?? rec.generatedAtMs;
    const nextRecMs =
      i + 1 < approvedWithTimestamps.length
        ? approvedWithTimestamps[i + 1].resolvedAtMs ??
          approvedWithTimestamps[i + 1].generatedAtMs
        : Infinity;

    const subsequent = sessions.filter(
      (s) => s.timestampMs > decisionMs && s.timestampMs <= nextRecMs,
    );
    if (subsequent.length === 0) {
      continue;
    }

    observedApprovedCount += 1;
    totalSubsequentWorkouts += subsequent.length;
    for (const s of subsequent) {
      postReps.push(s.validReps);
      if (s.validReps >= rec.suggestedRepTarget) {
        targetMetCount += 1;
      }
    }

    const prior = sessions.filter((s) => s.timestampMs <= decisionMs);
    for (const p of prior.slice(-3)) {
      preReps.push(p.validReps);
    }
  }

  if (totalSubsequentWorkouts < 2) {
    return {
      status: 'insufficient_evidence',
      observedApprovedCount,
      subsequentWorkoutsAnalyzed: totalSubsequentWorkouts,
      approvedTargetMetRate: null,
      averagePostApprovalReps: null,
      averagePreApprovalReps: null,
      repDeltaAssociation: null,
      summary: `Only ${totalSubsequentWorkouts} subsequent workout session(s) recorded after approved recommendations; at least 2 are required for descriptive comparison.`,
    };
  }

  const avgPost = roundTo(mean(postReps), 2);
  const avgPre = preReps.length > 0 ? roundTo(mean(preReps), 2) : null;
  const repDeltaAssociation = avgPre !== null ? roundTo(avgPost - avgPre, 2) : null;
  const metRate = roundTo(targetMetCount / totalSubsequentWorkouts, 3);

  return {
    status: 'available',
    observedApprovedCount,
    subsequentWorkoutsAnalyzed: totalSubsequentWorkouts,
    approvedTargetMetRate: metRate,
    averagePostApprovalReps: avgPost,
    averagePreApprovalReps: avgPre,
    repDeltaAssociation,
    summary: `Across ${totalSubsequentWorkouts} workout(s) logged after ${observedApprovedCount} approved recommendation(s), sessions averaged ${avgPost} valid reps and met the suggested target ${Math.round(metRate * 100)}% of the time (descriptive association only; does not establish causation).`,
  };
}

export interface AnalyzeRecommendationsOptions {
  sessions?: readonly unknown[];
}

/**
 * Pure, deterministic Recommendation Analytics engine (Phase 3D.2.2 Step 2).
 * Accepts raw or stored recommendation records (and optional workout sessions for descriptive
 * post-decision association indicators) without mutating inputs or calling Gemini.
 */
export function computeRecommendationAnalytics(
  rawRecords: readonly unknown[],
  nowIso: string = new Date().toISOString(),
  options: AnalyzeRecommendationsOptions = {},
): RecommendationAnalytics {
  if (!Array.isArray(rawRecords)) {
    throw new Error('Recommendation analytics requires an array of records.');
  }

  const parsedNow = Date.parse(nowIso);
  if (Number.isNaN(parsedNow)) {
    throw new Error('nowIso must be a valid ISO-8601 timestamp string.');
  }
  const safeNowMs = parsedNow;
  const generatedAtIso = new Date(safeNowMs).toISOString();

  const { records, droppedCount } = normalizeRecommendationRecords(rawRecords);
  const normalizedSessions = options.sessions
    ? normalizeSessionHistory(options.sessions).sessions
    : [];

  const allTime = summarizeWindow(records);
  const last7Days = summarizeWindow(
    records.filter((r) => r.generatedAtMs >= safeNowMs - 7 * DAY_MS),
  );
  const last30Days = summarizeWindow(
    records.filter((r) => r.generatedAtMs >= safeNowMs - 30 * DAY_MS),
  );

  const suggestedTargets = records.map((r) => r.suggestedRepTarget);
  const averageSuggestedTarget =
    suggestedTargets.length > 0 ? roundTo(mean(suggestedTargets), 2) : null;

  const deltas = records
    .map((r) => r.targetDelta)
    .filter((d): d is number => d !== null);
  const averageTargetDelta = deltas.length > 0 ? roundTo(mean(deltas), 2) : null;

  const categoryBreakdown: CategoryAnalyticsEntry[] = ALL_CATEGORIES.map((category) => {
    const matching = records.filter((r) => r.recommendationCategory === category);
    const approved = matching.filter((r) => r.recommendationStatus === 'approved').length;
    const dismissed = matching.filter((r) => r.recommendationStatus === 'dismissed').length;
    const pending = matching.filter((r) => r.recommendationStatus === 'pending_approval').length;
    const superseded = matching.filter((r) => r.recommendationStatus === 'superseded').length;
    const resolved = approved + dismissed;

    return {
      category,
      total: matching.length,
      approved,
      dismissed,
      pending,
      superseded,
      approvalPct: resolved > 0 ? roundTo((approved / resolved) * 100, 1) : null,
      averageSuggestedTarget:
        matching.length > 0 ? roundTo(mean(matching.map((m) => m.suggestedRepTarget)), 2) : null,
    };
  });

  let mostFrequentCategory: RecommendationCategory | null = null;
  let maxCategoryTotal = 0;
  for (const entry of categoryBreakdown) {
    if (entry.total > maxCategoryTotal) {
      maxCategoryTotal = entry.total;
      mostFrequentCategory = entry.category;
    }
  }

  let recentDismissalStreak = 0;
  const resolvedChronological = records.filter(
    (r) => r.recommendationStatus === 'approved' || r.recommendationStatus === 'dismissed',
  );
  for (let i = resolvedChronological.length - 1; i >= 0; i -= 1) {
    if (resolvedChronological[i].recommendationStatus === 'dismissed') {
      recentDismissalStreak += 1;
    } else {
      break;
    }
  }

  const latestResolved = resolvedChronological[resolvedChronological.length - 1] ?? null;
  const latestDecisionAtIso = latestResolved
    ? latestResolved.resolvedAtIso ?? latestResolved.generatedAtIso
    : null;

  const decisionTrend = computeDecisionTrend(records);
  const effectiveness = computeEffectiveness(records, normalizedSessions);

  const history: RecommendationHistoryEntry[] = [...records]
    .reverse()
    .map((r) => ({
      recommendationId: r.recommendationId,
      generatedAtIso: r.generatedAtIso,
      recommendationCategory: r.recommendationCategory,
      suggestedRepTarget: r.suggestedRepTarget,
      previousRepTarget: r.previousRepTarget,
      targetDelta: r.targetDelta,
      recommendationStatus: r.recommendationStatus,
      resolvedAtIso: r.resolvedAtIso,
      resolutionSource: r.resolutionSource,
    }));

  const summary =
    records.length === 0
      ? 'No recommendations have been recorded yet.'
      : allTime.resolvedCount === 0
        ? `${records.length} recommendation(s) recorded with 0 explicit approvals or dismissals yet.`
        : `${allTime.approvedCount} of ${allTime.resolvedCount} resolved recommendation(s) approved (${Math.round((allTime.acceptanceRate ?? 0) * 100)}% approval rate).`;

  return RecommendationAnalyticsSchema.parse({
    generatedAtIso,
    totalRecorded: records.length,
    droppedInvalidCount: droppedCount,
    pendingCount: allTime.pendingCount,
    approvedCount: allTime.approvedCount,
    dismissedCount: allTime.dismissedCount,
    supersededCount: allTime.supersededCount,
    resolvedCount: allTime.resolvedCount,
    acceptanceRate: allTime.acceptanceRate,
    dismissalRate: allTime.dismissalRate,
    averageSuggestedTarget,
    averageTargetDelta,
    mostFrequentCategory,
    recentDismissalStreak,
    latestDecisionAtIso,
    categoryBreakdown,
    timeWindows: {
      last7Days,
      last30Days,
      allTime,
    },
    decisionTrend,
    effectiveness,
    history,
    summary,
  });
}
