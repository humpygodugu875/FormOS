import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { fetchRecommendationAnalytics } from '../src/features/profile/trainingProfileClient';
import { InMemoryRecommendationStorageAdapter } from '../src/services/recommendationStorage';
import { InMemoryWorkoutStorageAdapter, type StoredWorkoutSession } from '../src/services/workoutStorage';
import { loadServerEnv } from '../server/env';
import { computeRecommendationAnalytics } from '../server/recommendationAnalytics';
import {
  RecommendationAnalyticsResponseSchema,
  type RecommendationCategory,
  type StoredRecommendationRecord,
} from '../server/recommendationTypes';
import {
  handleFormosHttpRequest,
  RECOMMENDATION_ANALYTICS_PATH,
  RECOMMENDATION_EVALUATE_PATH,
  TRAINING_PROFILE_ANALYZE_PATH,
} from '../server/trainingProfileRoute';

const NOW_ISO = '2026-12-10T12:00:00.000Z';

function makeRecord(
  idx: number,
  overrides: Partial<StoredRecommendationRecord> = {},
): StoredRecommendationRecord {
  const ts = new Date(Date.parse('2026-12-01T10:00:00.000Z') + idx * 86_400_000).toISOString();
  return {
    recommendationId: `rec-ana-${idx}`,
    generatedAtIso: ts,
    workoutType: 'squat',
    recommendationCategory: 'progression',
    suggestedRepTarget: 11,
    previousRepTarget: 10,
    confidence: 'moderate',
    dataCompleteness: 'sufficient',
    rationale: 'Sustained improvement supports conservative progression.',
    supportingEvidence: { completed_workouts: 4 },
    warnings: [],
    requiresUserApproval: true,
    recommendationStatus: 'pending_approval',
    analyzedSessionCount: 4,
    resolvedAtIso: null,
    resolutionSource: null,
    ...overrides,
  };
}

function makeWorkout(
  idx: number,
  timestampIso: string,
  validReps: number,
): StoredWorkoutSession {
  return {
    id: `wrk-${idx}`,
    timestampIso,
    workoutType: 'squat',
    validReps,
    incompleteReps: 0,
    totalRepetitions: validReps,
    durationSec: 60,
    averageTempoNotation: '2-1-2',
    averageRepDurationSec: 5,
    averageDepth: 'Moderate',
    feedbackFrequency: {
      excessive_torso_lean: 0,
      knee_alignment_deviation: 0,
      left_right_asymmetry: 0,
      incomplete_depth: 0,
      unstable_tracking: 0,
    },
    status: 'completed',
    notes: [],
  };
}

describe('Phase 3D.2.2 Step 2 — Recommendation Analytics Engine & API', () => {
  it('1. handles empty recommendation history cleanly with unavailable rates as null', () => {
    const analytics = computeRecommendationAnalytics([], NOW_ISO);

    expect(analytics.totalRecorded).toBe(0);
    expect(analytics.approvedCount).toBe(0);
    expect(analytics.dismissedCount).toBe(0);
    expect(analytics.pendingCount).toBe(0);
    expect(analytics.supersededCount).toBe(0);
    expect(analytics.acceptanceRate).toBeNull();
    expect(analytics.dismissalRate).toBeNull();
    expect(analytics.averageSuggestedTarget).toBeNull();
    expect(analytics.averageTargetDelta).toBeNull();
    expect(analytics.mostFrequentCategory).toBeNull();
    expect(analytics.categoryBreakdown).toHaveLength(6);
    expect(analytics.effectiveness.status).toBe('insufficient_evidence');
  });

  it('2. analyzes one pending recommendation without treating unresolved status as rejection', () => {
    const analytics = computeRecommendationAnalytics(
      [makeRecord(1, { recommendationStatus: 'pending_approval', suggestedRepTarget: 11 })],
      NOW_ISO,
    );

    expect(analytics.totalRecorded).toBe(1);
    expect(analytics.pendingCount).toBe(1);
    expect(analytics.resolvedCount).toBe(0);
    expect(analytics.acceptanceRate).toBeNull();
    expect(analytics.dismissalRate).toBeNull();
    expect(analytics.averageSuggestedTarget).toBe(11);
  });

  it('3–5. tracks approved, dismissed, and superseded recommendation states accurately', () => {
    const records = [
      makeRecord(1, {
        recommendationStatus: 'approved',
        resolvedAtIso: '2026-12-03T10:00:00.000Z',
        resolutionSource: 'ui',
      }),
      makeRecord(2, {
        recommendationStatus: 'dismissed',
        resolvedAtIso: '2026-12-04T10:00:00.000Z',
        resolutionSource: 'ui',
      }),
      makeRecord(3, {
        recommendationStatus: 'superseded',
        resolvedAtIso: '2026-12-05T10:00:00.000Z',
        resolutionSource: 'system',
      }),
    ];

    const analytics = computeRecommendationAnalytics(records, NOW_ISO);

    expect(analytics.totalRecorded).toBe(3);
    expect(analytics.approvedCount).toBe(1);
    expect(analytics.dismissedCount).toBe(1);
    expect(analytics.supersededCount).toBe(1);
    expect(analytics.resolvedCount).toBe(2);
    expect(analytics.acceptanceRate).toBe(0.5);
    expect(analytics.dismissalRate).toBe(0.5);
  });

  it('6–9. calculates approval/dismissal rates and distribution across all six categories', () => {
    const categories: RecommendationCategory[] = [
      'progression',
      'maintenance',
      'reduced_target',
      'recovery_consideration',
      'beginner_starting_point',
      'insufficient_data',
    ];
    const records = [
      makeRecord(1, {
        recommendationCategory: 'progression',
        recommendationStatus: 'approved',
        suggestedRepTarget: 11,
        previousRepTarget: 10,
      }),
      makeRecord(2, {
        recommendationCategory: 'progression',
        recommendationStatus: 'approved',
        suggestedRepTarget: 12,
        previousRepTarget: 11,
      }),
      makeRecord(3, {
        recommendationCategory: 'progression',
        recommendationStatus: 'dismissed',
        suggestedRepTarget: 13,
        previousRepTarget: 12,
      }),
      makeRecord(4, {
        recommendationCategory: 'maintenance',
        recommendationStatus: 'approved',
        suggestedRepTarget: 10,
        previousRepTarget: 10,
      }),
      makeRecord(5, {
        recommendationCategory: 'reduced_target',
        recommendationStatus: 'dismissed',
        suggestedRepTarget: 8,
        previousRepTarget: 10,
      }),
      makeRecord(6, {
        recommendationCategory: 'recovery_consideration',
        recommendationStatus: 'pending_approval',
        suggestedRepTarget: 10,
        previousRepTarget: 10,
      }),
      makeRecord(7, {
        recommendationCategory: 'beginner_starting_point',
        recommendationStatus: 'approved',
        suggestedRepTarget: 8,
        previousRepTarget: 10,
      }),
      makeRecord(8, {
        recommendationCategory: 'insufficient_data',
        recommendationStatus: 'superseded',
        suggestedRepTarget: 8,
        previousRepTarget: 10,
      }),
    ];

    const analytics = computeRecommendationAnalytics(records, NOW_ISO);

    expect(analytics.approvedCount).toBe(4);
    expect(analytics.dismissedCount).toBe(2);
    expect(analytics.resolvedCount).toBe(6);
    expect(analytics.acceptanceRate).toBe(0.667);
    expect(analytics.dismissalRate).toBe(0.333);
    expect(analytics.mostFrequentCategory).toBe('progression');
    expect(analytics.categoryBreakdown.map((c) => c.category)).toEqual(categories);

    const prog = analytics.categoryBreakdown.find((c) => c.category === 'progression')!;
    expect(prog).toMatchObject({
      total: 3,
      approved: 2,
      dismissed: 1,
      approvalPct: 66.7,
      averageSuggestedTarget: 12,
    });
    expect(analytics.decisionTrend.direction).toBe('stable');
  });

  it('10–11. slices 7-day and 30-day time windows accurately relative to referenceNowIso', () => {
    const records = [
      makeRecord(1, {
        generatedAtIso: '2026-12-08T10:00:00.000Z', // 2 days ago (in 7d & 30d)
        recommendationStatus: 'approved',
      }),
      makeRecord(2, {
        generatedAtIso: '2026-11-25T10:00:00.000Z', // 15 days ago (only 30d & allTime)
        recommendationStatus: 'dismissed',
      }),
      makeRecord(3, {
        generatedAtIso: '2026-10-01T10:00:00.000Z', // 70 days ago (only allTime)
        recommendationStatus: 'approved',
      }),
    ];

    const analytics = computeRecommendationAnalytics(records, NOW_ISO);

    expect(analytics.timeWindows.last7Days.totalEvaluated).toBe(1);
    expect(analytics.timeWindows.last7Days.approvedCount).toBe(1);
    expect(analytics.timeWindows.last7Days.acceptanceRate).toBe(1);

    expect(analytics.timeWindows.last30Days.totalEvaluated).toBe(2);
    expect(analytics.timeWindows.last30Days.approvedCount).toBe(1);
    expect(analytics.timeWindows.last30Days.dismissedCount).toBe(1);
    expect(analytics.timeWindows.last30Days.acceptanceRate).toBe(0.5);

    expect(analytics.timeWindows.allTime.totalEvaluated).toBe(3);
    expect(analytics.timeWindows.allTime.acceptanceRate).toBe(0.667);
  });

  it('12–15. skips invalid timestamps, handles missing metrics and zero previous targets without fabrication, and orders history newest-first', () => {
    const mixed: unknown[] = [
      { ...makeRecord(1), generatedAtIso: 'not-a-timestamp' },
      makeRecord(2, {
        recommendationId: 'rec-older',
        generatedAtIso: '2026-12-02T10:00:00.000Z',
        previousRepTarget: null,
        suggestedRepTarget: 8,
        resolvedAtIso: null,
        resolutionSource: null,
      }),
      {
        ...makeRecord(3, {
          recommendationId: 'rec-zero-prev',
          generatedAtIso: '2026-12-09T10:00:00.000Z',
          suggestedRepTarget: 12,
        }),
        previousRepTarget: 0, // Zero previous target must be treated as unavailable, NOT subtracted!
      },
    ];

    const analytics = computeRecommendationAnalytics(mixed, NOW_ISO);

    expect(analytics.droppedInvalidCount).toBe(1);
    expect(analytics.totalRecorded).toBe(2);
    expect(analytics.averageTargetDelta).toBeNull();
    expect(analytics.history.map((h) => h.recommendationId)).toEqual(['rec-zero-prev', 'rec-older']);
    expect(analytics.history[0].previousRepTarget).toBeNull();
    expect(analytics.history[0].targetDelta).toBeNull();
  });

  it('16 & 22. returns deterministic identical outputs and never mutates input arrays or records', () => {
    const records = [
      makeRecord(1, { recommendationStatus: 'approved', suggestedRepTarget: 11, previousRepTarget: 10 }),
      makeRecord(2, { recommendationStatus: 'dismissed', suggestedRepTarget: 12, previousRepTarget: 11 }),
    ];
    const snapshotBefore = JSON.stringify(records);

    const first = computeRecommendationAnalytics(records, NOW_ISO);
    const second = computeRecommendationAnalytics(records, NOW_ISO);

    expect(first).toEqual(second);
    expect(JSON.stringify(records)).toBe(snapshotBefore);
  });

  it('17–21. validates analytics HTTP requests (400, 413), rejects invalid outputs, integrates client fetch, and protects existing routes', async () => {
    // 17 direct invalid call
    expect(() =>
      computeRecommendationAnalytics('not-an-array' as unknown as unknown[], NOW_ISO),
    ).toThrow();
    expect(() => computeRecommendationAnalytics([], 'bad-date')).toThrow();

    // 18 invalid output schema check
    const validAnalytics = computeRecommendationAnalytics([], NOW_ISO);
    expect(
      RecommendationAnalyticsResponseSchema.safeParse({
        ...validAnalytics,
        acceptanceRate: 1.5, // invalid > 1
      }).success,
    ).toBe(false);
    expect(
      RecommendationAnalyticsResponseSchema.safeParse({ totalRecorded: 0 }).success,
    ).toBe(false);

    const env = loadServerEnv({
      PORT: '8787',
      CLIENT_ORIGIN: 'http://localhost:5173',
      GEMINI_API_KEY: '',
    });
    const server = createServer((req, res) => {
      void handleFormosHttpRequest(req, res, env);
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 17 HTTP invalid inputs
      const invalidReq = await fetch(`${baseUrl}${RECOMMENDATION_ANALYTICS_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: [{ recommendationId: '' }] }),
      });
      expect(invalidReq.status).toBe(400);

      const badJson = await fetch(`${baseUrl}${RECOMMENDATION_ANALYTICS_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid',
      });
      expect(badJson.status).toBe(400);

      // 19 HTTP 413 oversized payload (> 64 KB)
      const hugePayload = JSON.stringify({
        records: [makeRecord(1, { rationale: 'x'.repeat(70_000) })],
      });
      const oversizedRes = await fetch(`${baseUrl}${RECOMMENDATION_ANALYTICS_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hugePayload,
      });
      expect(oversizedRes.status).toBe(413);
      expect(await oversizedRes.json()).toMatchObject({ error: 'PAYLOAD_TOO_LARGE' });

      // 20 HTTP endpoint integration via fetchRecommendationAnalytics
      const recStorage = new InMemoryRecommendationStorageAdapter([
        makeRecord(1, {
          recommendationStatus: 'approved',
          resolvedAtIso: '2026-12-02T10:00:00.000Z',
          resolutionSource: 'ui',
          suggestedRepTarget: 11,
        }),
      ]);
      const wrkStorage = new InMemoryWorkoutStorageAdapter([
        makeWorkout(1, '2026-12-01T10:00:00.000Z', 10),
        makeWorkout(2, '2026-12-03T10:00:00.000Z', 11),
        makeWorkout(3, '2026-12-05T10:00:00.000Z', 12),
      ]);

      const fetched = await fetchRecommendationAnalytics({
        recommendationStorage: recStorage,
        workoutStorage: wrkStorage,
        referenceNowIso: NOW_ISO,
        fetchImpl: (input, init) => {
          const url = typeof input === 'string' ? `${baseUrl}${input}` : input;
          return fetch(url, init);
        },
      });
      expect(fetched.approvedCount).toBe(1);
      expect(fetched.effectiveness.status).toBe('available');
      expect(fetched.effectiveness.approvedTargetMetRate).toBe(1);

      // 21 Regression checks for existing routes
      expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
      expect(
        (
          await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessions: [] }),
          })
        ).status,
      ).toBe(200);
      const emptyProfile = await (
        await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessions: [] }),
        })
      ).json();
      expect(
        (
          await fetch(`${baseUrl}${RECOMMENDATION_EVALUATE_PATH}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trainingProfile: emptyProfile, currentTargetReps: 10 }),
          })
        ).status,
      ).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('23–24. reports descriptive effectiveness associations when >= 2 subsequent workouts exist and marks insufficient evidence otherwise', () => {
    const approvedRec = makeRecord(1, {
      recommendationStatus: 'approved',
      resolvedAtIso: '2026-12-03T10:00:00.000Z',
      suggestedRepTarget: 12,
      previousRepTarget: 10,
    });

    // 24. Only 1 subsequent workout -> insufficient_evidence
    const singlePost = computeRecommendationAnalytics([approvedRec], NOW_ISO, {
      sessions: [
        makeWorkout(1, '2026-12-02T10:00:00.000Z', 10),
        makeWorkout(2, '2026-12-04T10:00:00.000Z', 12),
      ],
    });
    expect(singlePost.effectiveness.status).toBe('insufficient_evidence');
    expect(singlePost.effectiveness.approvedTargetMetRate).toBeNull();

    // 23. Multiple subsequent workouts -> descriptive non-causal association reported
    const multiPost = computeRecommendationAnalytics([approvedRec], NOW_ISO, {
      sessions: [
        makeWorkout(1, '2026-12-01T10:00:00.000Z', 9),
        makeWorkout(2, '2026-12-02T10:00:00.000Z', 10),
        makeWorkout(3, '2026-12-04T10:00:00.000Z', 12),
        makeWorkout(4, '2026-12-06T10:00:00.000Z', 11),
      ],
    });
    expect(multiPost.effectiveness.status).toBe('available');
    expect(multiPost.effectiveness.observedApprovedCount).toBe(1);
    expect(multiPost.effectiveness.subsequentWorkoutsAnalyzed).toBe(2);
    expect(multiPost.effectiveness.averagePostApprovalReps).toBe(11.5);
    expect(multiPost.effectiveness.averagePreApprovalReps).toBe(9.5);
    expect(multiPost.effectiveness.repDeltaAssociation).toBe(2);
    expect(multiPost.effectiveness.approvedTargetMetRate).toBe(0.5);
    expect(multiPost.effectiveness.summary).toContain('does not establish causation');
  });
});
