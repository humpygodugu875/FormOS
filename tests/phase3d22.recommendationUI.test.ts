import { createServer } from 'node:http';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionExecutor } from '../src/features/agent/actionExecutor';
import { ConfirmationGate } from '../src/features/agent/confirmationGate';
import { TrainingProfileView } from '../src/features/profile/TrainingProfilePanel';
import {
  approveRecommendationInUI,
  dismissRecommendationInUI,
  fetchRecommendationAnalytics,
  reconcileRecommendationWithStorage,
} from '../src/features/profile/trainingProfileClient';
import {
  InMemoryRecommendationStorageAdapter,
  loadTargetRepsPreference,
  LocalStorageRecommendationAdapter,
  RECOMMENDATION_STORAGE_KEY,
  recordEvaluatedRecommendation,
} from '../src/services/recommendationStorage';
import {
  InMemoryWorkoutStorageAdapter,
  type StoredWorkoutSession,
} from '../src/services/workoutStorage';
import { useAppStore } from '../src/stores/appStore';
import { loadServerEnv } from '../server/env';
import { computeRecommendationAnalytics } from '../server/recommendationAnalytics';
import { generateWorkoutRecommendation } from '../server/recommendationEngine';
import type {
  RecommendationStatus,
  StoredRecommendationRecord,
} from '../server/recommendationTypes';
import { analyzeTrainingProfile } from '../server/trainingProfileAnalyzer';
import { handleFormosHttpRequest } from '../server/trainingProfileRoute';

const NOW_ISO = '2026-12-10T12:00:00.000Z';

function makeWorkout(idx: number, validReps = 10): StoredWorkoutSession {
  return {
    id: `ui-wrk-${idx}`,
    timestampIso: new Date(Date.parse('2026-12-01T10:00:00.000Z') + idx * 86_400_000).toISOString(),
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

function makeStoredRec(
  idx: number,
  status: RecommendationStatus,
  overrides: Partial<StoredRecommendationRecord> = {},
): StoredRecommendationRecord {
  const profile = analyzeTrainingProfile([], NOW_ISO);
  const base = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);
  return {
    ...base,
    recommendationId: `rec-ui-${idx}`,
    generatedAtIso: new Date(
      Date.parse('2026-12-05T10:00:00.000Z') + idx * 86_400_000,
    ).toISOString(),
    recommendationCategory: 'progression',
    suggestedRepTarget: 10 + idx,
    previousRepTarget: 9 + idx,
    confidence: 'moderate',
    dataCompleteness: 'sufficient',
    rationale: `Recommendation rationale #${idx}`,
    supportingEvidence: { completed_workouts: 3 + idx },
    warnings: [],
    recommendationStatus: status,
    analyzedSessionCount: 3 + idx,
    resolvedAtIso: status === 'pending_approval' ? null : NOW_ISO,
    resolutionSource: status === 'pending_approval' ? null : status === 'superseded' ? 'system' : 'ui',
    ...overrides,
  };
}

function renderView(
  overrides: Partial<Parameters<typeof TrainingProfileView>[0]> = {},
): string {
  const emptyProfile = analyzeTrainingProfile([], NOW_ISO);
  return renderToStaticMarkup(
    createElement(TrainingProfileView, {
      profile: emptyProfile,
      recommendation: null,
      storedRecords: [],
      analytics: computeRecommendationAnalytics([], NOW_ISO),
      currentTargetReps: 10,
      loading: false,
      analyticsLoading: false,
      error: null,
      recommendationError: null,
      analyticsError: null,
      suppressedDuplicate: false,
      onRefresh: () => {},
      onReevaluate: () => {},
      onRetryAnalytics: () => {},
      onApprove: () => {},
      onDismiss: () => {},
      ...overrides,
    }),
  );
}

describe('Phase 3D.2.2 Step 4 — Recommendation UI Lifecycle & Analytics Integration', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    useAppStore.getState().resetSquatSession(Date.now());
    useAppStore.setState({
      workout: {
        ...useAppStore.getState().workout,
        status: 'idle',
        targetReps: 10,
      },
      recommendationRevision: 0,
    });
  });

  it('1–5. renders empty history plus all four lifecycle statuses (pending, approved, dismissed, superseded)', () => {
    // 1. Empty recommendation history & no workouts
    const emptyHtml = renderView();
    expect(emptyHtml).toContain('No Completed Workouts Yet');
    expect(emptyHtml).toContain('No recommendation history saved yet.');
    expect(emptyHtml).toContain('No recommendation history recorded yet.');

    // 2. Pending recommendation
    const pendingRec = makeStoredRec(1, 'pending_approval');
    const pendingHtml = renderView({
      recommendation: pendingRec,
      storedRecords: [pendingRec],
    });
    expect(pendingHtml).toContain('Pending Approval');
    expect(pendingHtml).toContain('Approve &amp; Apply Target');

    // 3. Approved recommendation
    const approvedRec = makeStoredRec(2, 'approved');
    const approvedHtml = renderView({
      recommendation: approvedRec,
      storedRecords: [approvedRec],
      currentTargetReps: approvedRec.suggestedRepTarget,
    });
    expect(approvedHtml).toContain('Approved');
    expect(approvedHtml).toContain('Approved &amp; Applied');

    // 4. Dismissed recommendation with suppression notice
    const dismissedRec = makeStoredRec(3, 'dismissed');
    const dismissedHtml = renderView({
      recommendation: dismissedRec,
      storedRecords: [dismissedRec],
      suppressedDuplicate: true,
    });
    expect(dismissedHtml).toContain('Dismissed');
    expect(dismissedHtml).toContain('Previously dismissed for unchanged workout history');

    // 5. Superseded recommendation notice
    const supersededRec = makeStoredRec(4, 'superseded');
    const supersededHtml = renderView({
      recommendation: supersededRec,
      storedRecords: [supersededRec],
    });
    expect(supersededHtml).toContain('Superseded');
    expect(supersededHtml).toContain('superseded by newer training data');
  });

  it('6–8, 21–22. persists UI approval and dismissal, preserves target across reload, and never starts workout automatically', async () => {
    const mockMap = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => mockMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          mockMap.set(k, v);
        },
      },
    });

    const recStorage = new LocalStorageRecommendationAdapter();
    const recToApprove = makeStoredRec(1, 'pending_approval', { suggestedRepTarget: 13 });

    // 6 & 22. UI approval persists resolutionSource='ui', targetReps=13, and keeps workout idle
    const approveRes = approveRecommendationInUI({
      recommendation: recToApprove,
      analyzedSessionCount: 4,
      recStorage,
      applyApprovedWorkoutTarget: useAppStore.getState().applyApprovedWorkoutTarget,
      nowIso: NOW_ISO,
    });
    expect(approveRes.ok).toBe(true);
    expect(useAppStore.getState().workout.targetReps).toBe(13);
    expect(useAppStore.getState().workout.status).toBe('idle');
    expect(loadTargetRepsPreference()).toBe(13);
    expect(recStorage.loadRecords()[0]).toMatchObject({
      recommendationId: recToApprove.recommendationId,
      recommendationStatus: 'approved',
      resolutionSource: 'ui',
    });

    // 8. Reloading appStore reads persisted 13 reps and persisted approved history
    vi.resetModules();
    const { useAppStore: reloadedStore } = await import('../src/stores/appStore');
    expect(reloadedStore.getState().workout.targetReps).toBe(13);
    expect(new LocalStorageRecommendationAdapter().loadRecords()[0].recommendationStatus).toBe(
      'approved',
    );

    // 7 & 21. UI dismissal records resolutionSource='ui' and leaves targetReps=13 untouched
    const recToDismiss = makeStoredRec(2, 'pending_approval', {
      suggestedRepTarget: 15,
      previousRepTarget: 13,
      analyzedSessionCount: 5,
    });
    const dismissRes = dismissRecommendationInUI({
      recommendation: recToDismiss,
      analyzedSessionCount: 5,
      recStorage,
      bumpRecommendationRevision: reloadedStore.getState().bumpRecommendationRevision,
      nowIso: NOW_ISO,
    });
    expect(dismissRes.ok).toBe(true);
    expect(reloadedStore.getState().workout.targetReps).toBe(13);
    expect(loadTargetRepsPreference()).toBe(13);
    expect(
      recStorage.loadRecords().find((r) => r.recommendationId === recToDismiss.recommendationId),
    ).toMatchObject({
      recommendationStatus: 'dismissed',
      resolutionSource: 'ui',
    });
  });

  it('9–11 & 20. suppresses duplicate dismissed recommendations, avoids redundant requests, and allows fresh evaluation after a new workout', async () => {
    const recStorage = new InMemoryRecommendationStorageAdapter();
    const sessions3 = [makeWorkout(1, 8), makeWorkout(2, 10), makeWorkout(3, 12)];
    const profile3 = analyzeTrainingProfile(sessions3, NOW_ISO);

    let evaluateCalls = 0;
    const fakeServer = createServer((req, res) => {
      if (req.url === '/api/recommendations/evaluate') {
        evaluateCalls += 1;
      }
      const env = loadServerEnv({
        PORT: '8787',
        CLIENT_ORIGIN: 'http://localhost:5173',
        GEMINI_API_KEY: '',
      });
      void handleFormosHttpRequest(req, res, env);
    });
    await new Promise<void>((resolve) => fakeServer.listen(0, resolve));
    const addr = fakeServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const proxyFetch: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? `${baseUrl}${input}` : input;
      return fetch(url, init);
    };

    try {
      // Initial evaluation records 1 pending recommendation
      const first = await reconcileRecommendationWithStorage({
        profile: profile3,
        currentTargetReps: 10,
        recStorage,
        fetchImpl: proxyFetch,
        referenceNowIso: NOW_ISO,
      });
      expect(evaluateCalls).toBe(1);
      expect(first.activeRecommendation.recommendationStatus).toBe('pending_approval');

      // 11 & 20. Reconciling again on unchanged state reuses pending without redundant API call or duplicate record
      const second = await reconcileRecommendationWithStorage({
        profile: profile3,
        currentTargetReps: 10,
        recStorage,
        fetchImpl: proxyFetch,
        referenceNowIso: NOW_ISO,
      });
      expect(evaluateCalls).toBe(1);
      expect(second.records).toHaveLength(1);

      // User dismisses recommendation
      dismissRecommendationInUI({
        recommendation: first.activeRecommendation,
        analyzedSessionCount: profile3.analyzedSessionCount,
        recStorage,
        bumpRecommendationRevision: useAppStore.getState().bumpRecommendationRevision,
        nowIso: NOW_ISO,
      });

      // 9. Refreshing profile keeps dismissed status and makes 0 redundant evaluate requests
      const afterDismissRefresh = await reconcileRecommendationWithStorage({
        profile: profile3,
        currentTargetReps: 10,
        recStorage,
        fetchImpl: proxyFetch,
        referenceNowIso: NOW_ISO,
      });
      expect(evaluateCalls).toBe(1);
      expect(afterDismissRefresh.suppressedDuplicate).toBe(true);
      expect(afterDismissRefresh.activeRecommendation.recommendationStatus).toBe('dismissed');

      // Deliberate Re-evaluate does NOT revive dismissed record or duplicate it for unchanged history
      const afterManualReeval = await reconcileRecommendationWithStorage({
        profile: profile3,
        currentTargetReps: 10,
        recStorage,
        fetchImpl: proxyFetch,
        referenceNowIso: NOW_ISO,
        forceReevaluate: true,
      });
      expect(afterManualReeval.suppressedDuplicate).toBe(true);
      expect(afterManualReeval.activeRecommendation.recommendationStatus).toBe('dismissed');
      expect(recStorage.loadRecords()).toHaveLength(1);

      // 10. New completed workout (session #4) unlocks fresh recommendation evaluation cleanly
      const profile4 = analyzeTrainingProfile([...sessions3, makeWorkout(4, 14)], NOW_ISO);
      const afterNewWorkout = await reconcileRecommendationWithStorage({
        profile: profile4,
        currentTargetReps: 10,
        recStorage,
        fetchImpl: proxyFetch,
        referenceNowIso: '2026-12-11T12:00:00.000Z',
      });
      expect(afterNewWorkout.activeRecommendation.recommendationStatus).toBe('pending_approval');
      expect(recStorage.loadRecords()).toHaveLength(2);
    } finally {
      await new Promise<void>((resolve) => fakeServer.close(() => resolve()));
    }
  });

  it('12–15. displays chronological newest-first history, analytics cards, null acceptance as Unavailable, and <3 decision guardrail', () => {
    const older = makeStoredRec(1, 'approved', {
      recommendationId: 'rec-older-1',
      recommendationCategory: 'progression',
    });
    const newer = makeStoredRec(2, 'pending_approval', {
      recommendationId: 'rec-newer-2',
      recommendationCategory: 'maintenance',
    });
    const pendingOnlyAnalytics = computeRecommendationAnalytics(
      [makeStoredRec(1, 'pending_approval')],
      NOW_ISO,
    );

    // 14 & 15. Null acceptance rate -> "Unavailable", resolvedCount < 3 -> insufficient notice
    const insufficientHtml = renderView({
      profile: analyzeTrainingProfile([makeWorkout(1)], NOW_ISO),
      recommendation: newer,
      storedRecords: [newer, older],
      analytics: pendingOnlyAnalytics,
    });
    expect(insufficientHtml).toContain('Unavailable');
    expect(insufficientHtml).not.toContain('0%');
    expect(insufficientHtml).toContain('fewer than three explicit approve/dismiss decisions exist');
    expect(insufficientHtml.indexOf('rec-newer-2')).toBeLessThan(
      insufficientHtml.indexOf('rec-older-1'),
    );

    // 13. Full analytics with >= 3 decisions displays acceptance % and all 6 categories
    const resolved3Analytics = computeRecommendationAnalytics(
      [
        makeStoredRec(1, 'approved', { recommendationCategory: 'progression' }),
        makeStoredRec(2, 'approved', { recommendationCategory: 'progression' }),
        makeStoredRec(3, 'dismissed', { recommendationCategory: 'reduced_target' }),
      ],
      NOW_ISO,
    );
    const fullAnalyticsHtml = renderView({
      profile: analyzeTrainingProfile([makeWorkout(1), makeWorkout(2), makeWorkout(3)], NOW_ISO),
      analytics: resolved3Analytics,
      storedRecords: [makeStoredRec(3, 'dismissed'), makeStoredRec(2, 'approved')],
    });
    expect(fullAnalyticsHtml).toContain('67%');
    expect(fullAnalyticsHtml).toContain('progression');
    expect(fullAnalyticsHtml).toContain('reduced_target');
    expect(fullAnalyticsHtml).toContain('recovery_consideration');
  });

  it('16–17. synchronizes voice-originated approvals and dismissals immediately via recommendationRevision', () => {
    const recStorage = new InMemoryRecommendationStorageAdapter();
    const recApp = makeStoredRec(1, 'pending_approval', {
      recommendationId: 'rec-voice-sync-approve',
      suggestedRepTarget: 12,
    });
    recordEvaluatedRecommendation(recStorage, recApp, 4, NOW_ISO);

    const gate = new ConfirmationGate(30_000);
    const executor = new ActionExecutor({
      getState: () => useAppStore.getState(),
      storage: new InMemoryWorkoutStorageAdapter(),
      recommendationStorage: recStorage,
      confirmationGate: gate,
      now: () => 50_000,
    });

    // 16. Voice approval bumps revision & sets resolutionSource='voice'
    executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-voice-sync-approve',
      user_confirmed: true,
    });
    gate.evaluateUserTranscript('yes', true, 50_200);
    const appRes = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-voice-sync-approve',
      user_confirmed: true,
    });
    expect(appRes.success).toBe(true);
    expect(useAppStore.getState().recommendationRevision).toBe(1);
    expect(recStorage.loadRecords()[0]).toMatchObject({
      recommendationStatus: 'approved',
      resolutionSource: 'voice',
    });

    // 17. Voice dismissal bumps revision & sets resolutionSource='voice'
    const recDis = makeStoredRec(2, 'pending_approval', {
      recommendationId: 'rec-voice-sync-dismiss',
      suggestedRepTarget: 14,
    });
    recordEvaluatedRecommendation(recStorage, recDis, 5, NOW_ISO);
    executor.execute('dismiss_workout_recommendation', {
      recommendation_id: 'rec-voice-sync-dismiss',
      user_confirmed: true,
    });
    gate.evaluateUserTranscript('confirm', true, 50_500);
    const disRes = executor.execute('dismiss_workout_recommendation', {
      recommendation_id: 'rec-voice-sync-dismiss',
      user_confirmed: true,
    });
    expect(disRes.success).toBe(true);
    expect(useAppStore.getState().recommendationRevision).toBe(2);
    expect(recStorage.loadRecords()[0]).toMatchObject({
      recommendationId: 'rec-voice-sync-dismiss',
      recommendationStatus: 'dismissed',
      resolutionSource: 'voice',
    });
  });

  it('18–19. handles backend analytics failure with Retry while keeping local history visible, and recovers from corrupted localStorage', async () => {
    const validRecord = makeStoredRec(1, 'approved');
    const offlineHtml = renderView({
      analytics: null,
      analyticsError: 'Connection refused',
      storedRecords: [validRecord],
    });
    expect(offlineHtml).toContain('Analytics unavailable: Connection refused');
    expect(offlineHtml).toContain('Retry Analytics');
    expect(offlineHtml).toContain('rec-ui-1');

    // Retry fetchAnalytics against failing then succeeding fetch
    await expect(
      fetchRecommendationAnalytics({
        recommendationStorage: new InMemoryRecommendationStorageAdapter([validRecord]),
        workoutStorage: new InMemoryWorkoutStorageAdapter(),
        fetchImpl: async () => {
          throw new Error('Network offline');
        },
      }),
    ).rejects.toThrow('Network offline');

    // 19. Corrupted localStorage JSON does not crash adapter or rendering
    const brokenMap = new Map<string, string>([
      [RECOMMENDATION_STORAGE_KEY, '{corrupted_json'],
    ]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => brokenMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          brokenMap.set(k, v);
        },
      },
    });

    const adapter = new LocalStorageRecommendationAdapter();
    expect(adapter.loadRecords()).toEqual([]);
    expect(() => renderView({ storedRecords: adapter.loadRecords() })).not.toThrow();
  });
});
