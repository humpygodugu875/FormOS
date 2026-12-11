import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TARGET_REPS,
  InMemoryRecommendationStorageAdapter,
  loadTargetRepsPreference,
  LocalStorageRecommendationAdapter,
  RECOMMENDATION_STORAGE_KEY,
  recordEvaluatedRecommendation,
  saveTargetRepsPreference,
  TARGET_REPS_STORAGE_KEY,
  transitionRecommendationLifecycle,
} from '../src/services/recommendationStorage';
import { useAppStore } from '../src/stores/appStore';
import { generateWorkoutRecommendation } from '../server/recommendationEngine';
import {
  MAX_RECOMMENDATION_RECORDS,
  RecommendationAnalyticsRequestSchema,
  RecommendationAnalyticsSchema,
  StoredRecommendationRecordSchema,
  type WorkoutRecommendation,
} from '../server/recommendationTypes';
import { analyzeTrainingProfile } from '../server/trainingProfileAnalyzer';

const NOW_ISO = '2026-12-10T12:00:00.000Z';

function makeRecommendation(
  overrides: Partial<WorkoutRecommendation> = {},
): WorkoutRecommendation {
  const emptyProfile = analyzeTrainingProfile([], NOW_ISO);
  const base = generateWorkoutRecommendation(emptyProfile, 10, undefined, NOW_ISO);
  return {
    ...base,
    ...overrides,
  };
}

function createMockLocalStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    map,
  };
}

describe('Phase 3D.2.2 Step 1 — Recommendation Schemas, Persistence & Target Preferences', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    useAppStore.getState().resetSquatSession(Date.now());
  });

  it('1. validates extended schemas (superseded, StoredRecommendationRecord, RecommendationAnalytics)', () => {
    const rec = makeRecommendation({ recommendationStatus: 'superseded' });
    const storedParsed = StoredRecommendationRecordSchema.safeParse({
      ...rec,
      analyzedSessionCount: 0,
      resolvedAtIso: NOW_ISO,
      resolutionSource: 'system',
    });
    expect(storedParsed.success).toBe(true);

    const analyticsSample = {
      generatedAtIso: NOW_ISO,
      totalRecorded: 2,
      droppedInvalidCount: 0,
      pendingCount: 0,
      approvedCount: 1,
      dismissedCount: 1,
      supersededCount: 0,
      resolvedCount: 2,
      acceptanceRate: 0.5,
      dismissalRate: 0.5,
      averageSuggestedTarget: 11,
      averageTargetDelta: 1,
      mostFrequentCategory: 'progression',
      recentDismissalStreak: 1,
      latestDecisionAtIso: NOW_ISO,
      categoryBreakdown: [
        {
          category: 'progression',
          total: 2,
          approved: 1,
          dismissed: 1,
          pending: 0,
          superseded: 0,
          approvalPct: 50,
          averageSuggestedTarget: 11,
        },
      ],
      timeWindows: {
        last7Days: {
          totalEvaluated: 2,
          approvedCount: 1,
          dismissedCount: 1,
          supersededCount: 0,
          pendingCount: 0,
          resolvedCount: 2,
          acceptanceRate: 0.5,
          dismissalRate: 0.5,
        },
        last30Days: {
          totalEvaluated: 2,
          approvedCount: 1,
          dismissedCount: 1,
          supersededCount: 0,
          pendingCount: 0,
          resolvedCount: 2,
          acceptanceRate: 0.5,
          dismissalRate: 0.5,
        },
        allTime: {
          totalEvaluated: 2,
          approvedCount: 1,
          dismissedCount: 1,
          supersededCount: 0,
          pendingCount: 0,
          resolvedCount: 2,
          acceptanceRate: 0.5,
          dismissalRate: 0.5,
        },
      },
      decisionTrend: {
        direction: 'insufficient_data',
        recentAcceptanceRate: null,
        baselineAcceptanceRate: null,
        reason: 'At least 4 explicit approve/dismiss decisions are needed.',
      },
      effectiveness: {
        status: 'insufficient_evidence',
        observedApprovedCount: 0,
        subsequentWorkoutsAnalyzed: 0,
        approvedTargetMetRate: null,
        averagePostApprovalReps: null,
        averagePreApprovalReps: null,
        repDeltaAssociation: null,
        summary: 'Insufficient subsequent workout evidence.',
      },
      history: [],
      summary: '1 of 2 resolved recommendations approved.',
    };
    expect(RecommendationAnalyticsSchema.safeParse(analyticsSample).success).toBe(true);
    expect(
      RecommendationAnalyticsRequestSchema.safeParse({
        records: [storedParsed.success ? storedParsed.data : null],
      }).success,
    ).toBe(true);
  });

  it('2. returns empty array cleanly when storage is empty or SSR unavailable', () => {
    const inMemory = new InMemoryRecommendationStorageAdapter();
    expect(inMemory.loadRecords()).toEqual([]);

    const local = new LocalStorageRecommendationAdapter();
    expect(local.loadRecords()).toEqual([]);
  });

  it('3. persists and reloads valid recommendation records via localStorage with 100-record cap', () => {
    const mockStorage = createMockLocalStorage();
    vi.stubGlobal('window', { localStorage: mockStorage });

    const adapter = new LocalStorageRecommendationAdapter();
    const rec = makeRecommendation({
      recommendationId: 'rec-persist-1',
      suggestedRepTarget: 11,
      recommendationCategory: 'progression',
    });

    const saved = recordEvaluatedRecommendation(adapter, rec, 4, NOW_ISO);
    expect(saved.ok).toBe(true);
    expect(mockStorage.getItem(RECOMMENDATION_STORAGE_KEY)).not.toBeNull();

    const reloaded = adapter.loadRecords();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]).toMatchObject({
      recommendationId: 'rec-persist-1',
      recommendationStatus: 'pending_approval',
      analyzedSessionCount: 4,
      resolvedAtIso: null,
      resolutionSource: null,
    });

    // Enforce 100-record maximum capacity cleanly
    const overLimit = Array.from({ length: 115 }, (_, idx) => ({
      ...makeRecommendation({ recommendationId: `rec-cap-${idx}` }),
      analyzedSessionCount: idx,
      resolvedAtIso: null,
      resolutionSource: null,
    }));
    adapter.saveRecords(overLimit);
    expect(adapter.loadRecords()).toHaveLength(MAX_RECOMMENDATION_RECORDS);
  });

  it('4. prevents duplicate recording by ID and identical unchanged snapshot/category/target', () => {
    const storage = new InMemoryRecommendationStorageAdapter();
    const rec1 = makeRecommendation({
      recommendationId: 'rec-dup-1',
      recommendationCategory: 'progression',
      suggestedRepTarget: 11,
    });
    const rec2SameSnapshot = makeRecommendation({
      recommendationId: 'rec-dup-2',
      recommendationCategory: 'progression',
      suggestedRepTarget: 11,
    });

    const first = recordEvaluatedRecommendation(storage, rec1, 4, NOW_ISO);
    const sameId = recordEvaluatedRecommendation(storage, rec1, 4, NOW_ISO);
    const sameSnapshot = recordEvaluatedRecommendation(storage, rec2SameSnapshot, 4, NOW_ISO);

    expect(first.ok && !first.alreadyExists).toBe(true);
    expect(sameId.ok && sameId.alreadyExists).toBe(true);
    expect(sameSnapshot.ok && sameSnapshot.alreadyExists).toBe(true);
    expect(storage.loadRecords()).toHaveLength(1);
  });

  it('5. supports approval lifecycle transition and blocks duplicate transitions', () => {
    const storage = new InMemoryRecommendationStorageAdapter();
    const rec = makeRecommendation({ recommendationId: 'rec-approve-1', suggestedRepTarget: 8 });
    recordEvaluatedRecommendation(storage, rec, 0, NOW_ISO);

    const approved = transitionRecommendationLifecycle(
      storage,
      'rec-approve-1',
      'approved',
      'ui',
      '2026-12-10T12:05:00.000Z',
    );
    expect(approved.ok).toBe(true);
    if (approved.ok) {
      expect(approved.record.recommendationStatus).toBe('approved');
      expect(approved.record.resolutionSource).toBe('ui');
      expect(approved.record.resolvedAtIso).toBe('2026-12-10T12:05:00.000Z');
    }

    // Cannot re-approve or dismiss an already approved record
    const second = transitionRecommendationLifecycle(
      storage,
      'rec-approve-1',
      'dismissed',
      'voice',
    );
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.code).toBe('INVALID_STATE');
    }
  });

  it('6. supports dismissal lifecycle transition cleanly', () => {
    const storage = new InMemoryRecommendationStorageAdapter();
    const rec = makeRecommendation({ recommendationId: 'rec-dismiss-1', suggestedRepTarget: 11 });
    recordEvaluatedRecommendation(storage, rec, 3, NOW_ISO);

    const dismissed = transitionRecommendationLifecycle(
      storage,
      'rec-dismiss-1',
      'dismissed',
      'ui',
      '2026-12-10T12:06:00.000Z',
    );
    expect(dismissed.ok).toBe(true);
    if (dismissed.ok) {
      expect(dismissed.record.recommendationStatus).toBe('dismissed');
      expect(dismissed.record.resolutionSource).toBe('ui');
    }
    expect(storage.loadRecords()[0].recommendationStatus).toBe('dismissed');
  });

  it('7. marks older pending recommendations as superseded when a newer recommendation is recorded', () => {
    const storage = new InMemoryRecommendationStorageAdapter();
    const older = makeRecommendation({
      recommendationId: 'rec-old-pending',
      recommendationCategory: 'insufficient_data',
      suggestedRepTarget: 8,
    });
    const newer = makeRecommendation({
      recommendationId: 'rec-new-pending',
      recommendationCategory: 'progression',
      suggestedRepTarget: 11,
    });

    recordEvaluatedRecommendation(storage, older, 2, '2026-12-08T10:00:00.000Z');
    const second = recordEvaluatedRecommendation(storage, newer, 4, NOW_ISO);

    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.supersededCount).toBe(1);
    }

    const records = storage.loadRecords();
    expect(records).toHaveLength(2);
    expect(records[0].recommendationId).toBe('rec-new-pending');
    expect(records[0].recommendationStatus).toBe('pending_approval');
    expect(records[1].recommendationId).toBe('rec-old-pending');
    expect(records[1].recommendationStatus).toBe('superseded');
    expect(records[1].resolutionSource).toBe('system');
  });

  it('8. ignores malformed and legacy localStorage entries without throwing', () => {
    const mockStorage = createMockLocalStorage();
    mockStorage.setItem(RECOMMENDATION_STORAGE_KEY, '{broken-json');
    vi.stubGlobal('window', { localStorage: mockStorage });

    const adapter = new LocalStorageRecommendationAdapter();
    expect(adapter.loadRecords()).toEqual([]);

    const valid = makeRecommendation({ recommendationId: 'rec-valid-only' });
    mockStorage.setItem(
      RECOMMENDATION_STORAGE_KEY,
      JSON.stringify([
        null,
        { recommendationId: 'bad-status', recommendationStatus: 'unknown' },
        { ...valid, suggestedRepTarget: -5 },
        { ...valid, analyzedSessionCount: 1 },
      ]),
    );

    const parsed = adapter.loadRecords();
    expect(parsed).toHaveLength(1);
    expect(parsed[0].recommendationId).toBe('rec-valid-only');
  });

  it('9. persists approved target preference, enforces safe bounds, and initializes appStore on reload', async () => {
    const mockStorage = createMockLocalStorage();
    vi.stubGlobal('window', { localStorage: mockStorage });

    // Default when unset or invalid
    expect(loadTargetRepsPreference()).toBe(DEFAULT_TARGET_REPS);
    mockStorage.setItem(TARGET_REPS_STORAGE_KEY, 'not-a-number');
    expect(loadTargetRepsPreference()).toBe(DEFAULT_TARGET_REPS);
    mockStorage.setItem(TARGET_REPS_STORAGE_KEY, '999');
    expect(loadTargetRepsPreference()).toBe(DEFAULT_TARGET_REPS);

    // Invalid bounds rejected without overwriting valid stored value
    expect(saveTargetRepsPreference(14)).toBe(true);
    expect(saveTargetRepsPreference(0)).toBe(false);
    expect(saveTargetRepsPreference(-4)).toBe(false);
    expect(saveTargetRepsPreference(51)).toBe(false);
    expect(saveTargetRepsPreference(12.5)).toBe(false);
    expect(loadTargetRepsPreference()).toBe(14);

    // Verify fresh store module initialization picks up persisted 14 reps
    vi.resetModules();
    const { useAppStore: reloadedStore } = await import('../src/stores/appStore');
    expect(reloadedStore.getState().workout.targetReps).toBe(14);
    expect(reloadedStore.getState().workout.status).toBe('idle');
  });

  it('10. enforces target bounds, increments revision, persists target, and leaves workout state intact in appStore', () => {
    const mockStorage = createMockLocalStorage();
    vi.stubGlobal('window', { localStorage: mockStorage });

    const revBefore = useAppStore.getState().recommendationRevision;
    const statusBefore = useAppStore.getState().workout.status;

    // Invalid bounds (> safe ceiling or non-pending or requiresUserApproval=false) rejected
    expect(
      useAppStore
        .getState()
        .applyApprovedWorkoutTarget(makeRecommendation({ suggestedRepTarget: 30 }), 25),
    ).toBe(false);
    expect(
      useAppStore
        .getState()
        .applyApprovedWorkoutTarget(
          makeRecommendation({ recommendationStatus: 'superseded', suggestedRepTarget: 12 }),
        ),
    ).toBe(false);
    expect(useAppStore.getState().recommendationRevision).toBe(revBefore);

    // Valid approval updates targetReps, saves to localStorage, increments revision, does NOT start workout
    const validPending = makeRecommendation({
      recommendationId: 'rec-store-approve',
      suggestedRepTarget: 13,
      recommendationCategory: 'progression',
    });
    expect(useAppStore.getState().applyApprovedWorkoutTarget(validPending)).toBe(true);
    expect(useAppStore.getState().workout.targetReps).toBe(13);
    expect(useAppStore.getState().workout.status).toBe(statusBefore);
    expect(useAppStore.getState().recommendationRevision).toBe(revBefore + 1);
    expect(loadTargetRepsPreference()).toBe(13);
  });
});
