import { createServer } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { ActionExecutor } from '../src/features/agent/actionExecutor';
import { ConfirmationGate } from '../src/features/agent/confirmationGate';
import {
  REGISTERED_TOOL_NAMES,
  validateToolCallArguments,
} from '../src/features/agent/toolSchemas';
import { fetchRecommendationAnalytics } from '../src/features/profile/trainingProfileClient';
import type { VoiceAudioIO } from '../src/features/voice/voiceAudioClient';
import {
  VoiceSessionManager,
  type VoiceWebSocketLike,
} from '../src/features/voice/voiceSessionManager';
import {
  InMemoryRecommendationStorageAdapter,
  loadTargetRepsPreference,
  recordEvaluatedRecommendation,
} from '../src/services/recommendationStorage';
import { InMemoryWorkoutStorageAdapter } from '../src/services/workoutStorage';
import { initialSquatSnapshot, useAppStore } from '../src/stores/appStore';
import { loadServerEnv } from '../server/env';
import { generateWorkoutRecommendation } from '../server/recommendationEngine';
import type { WorkoutRecommendation } from '../server/recommendationTypes';
import { analyzeTrainingProfile } from '../server/trainingProfileAnalyzer';
import { handleFormosHttpRequest } from '../server/trainingProfileRoute';
import { FORMOS_SYSTEM_INSTRUCTION } from '../server/voiceConfig';
import {
  attachVoiceWebSocketServer,
  VOICE_WS_PATH,
  type LiveSessionLike,
} from '../server/voiceSocket';
import { FORMOS_FUNCTION_DECLARATIONS } from '../server/voiceTools';

const NOW_ISO = '2026-12-10T12:00:00.000Z';

function resetStore(targetReps = 10, cameraActive = true) {
  useAppStore.setState({
    cameraStatus: cameraActive ? 'active' : 'idle',
    poseEngine: { modelStatus: cameraActive ? 'ready' : 'uninitialized', delegate: 'GPU' },
    poseTelemetry: {
      detectedPeople: cameraActive ? 1 : 0,
      averageVisibility: cameraActive ? 0.9 : null,
      fps: cameraActive ? 28 : 0,
      inferenceMs: cameraActive ? 10 : 0,
      trackingStatus: cameraActive ? 'tracking' : 'idle',
    },
    workout: {
      status: 'idle',
      exerciseId: 'bodyweight_squat',
      currentSet: 1,
      targetReps,
      completedReps: 0,
      restRemainingSeconds: 0,
      startedAtIso: null,
      elapsedSeconds: 0,
    },
    squatSnapshot: {
      ...initialSquatSnapshot,
      state: cameraActive ? 'standing' : 'idle',
    },
    workoutSessionId: null,
    squatSessionStartedAtMs: null,
    squatSessionEndedAtMs: null,
    squatSessionEpoch: 0,
    pausedAtMs: null,
    pausedAccumulatedMs: 0,
    pauseReason: null,
    currentSessionNotes: [],
    lastSavedSessionId: null,
    pendingConfirmation: null,
    toolLogs: [],
    recommendationRevision: 0,
  });
}

function makePendingRecommendation(
  id: string,
  suggestedRepTarget = 11,
  overrides: Partial<WorkoutRecommendation> = {},
): WorkoutRecommendation {
  const profile = analyzeTrainingProfile([], NOW_ISO);
  const base = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);
  return {
    ...base,
    recommendationId: id,
    recommendationCategory: 'progression',
    suggestedRepTarget,
    previousRepTarget: 10,
    confidence: 'moderate',
    dataCompleteness: 'sufficient',
    rationale: `Sustained rep increase supports progressing to ${suggestedRepTarget} repetitions.`,
    supportingEvidence: { completed_workouts: 4, recent_avg_reps: 12 },
    warnings: ['Confirm explicitly before updating target.'],
    ...overrides,
  };
}

class MockWebSocket implements VoiceWebSocketLike {
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  sent: string[] = [];

  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  emitServerMessage(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

class MockAudioIO implements VoiceAudioIO {
  async requestAndPrepare(): Promise<void> {}
  async startCapture(): Promise<void> {}
  enqueuePlayback(): void {}
  clearPlayback(): void {}
  setPlaybackChangeHandler(): void {}
  async stop(): Promise<void> {}
}

describe('Phase 3D.2.2 Step 3 — Voice Tools & ConfirmationGate Integration', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    resetStore(10, true);
  });

  it('0. registers all 5 recommendation voice tools in schemas, Gemini declarations, and system instruction', () => {
    const toolNames = [
      'get_latest_workout_recommendation',
      'explain_workout_recommendation',
      'get_recommendation_analytics',
      'approve_workout_recommendation',
      'dismiss_workout_recommendation',
    ] as const;

    for (const name of toolNames) {
      expect(REGISTERED_TOOL_NAMES).toContain(name);
      expect(FORMOS_FUNCTION_DECLARATIONS.some((d) => d.name === name)).toBe(true);
      expect(FORMOS_SYSTEM_INSTRUCTION).toContain(name);
    }
  });

  it('1–3. retrieves pending recommendations, handles empty history, and explains actual rationale & evidence', () => {
    const recStorage = new InMemoryRecommendationStorageAdapter();
    const gate = new ConfirmationGate(30_000);
    const executor = new ActionExecutor({
      getState: () => useAppStore.getState(),
      storage: new InMemoryWorkoutStorageAdapter(),
      recommendationStorage: recStorage,
      confirmationGate: gate,
      now: () => 50_000,
    });

    // 2. Empty history
    const emptyLatest = executor.execute('get_latest_workout_recommendation', {});
    expect(emptyLatest.success).toBe(true);
    if (emptyLatest.success) {
      expect(emptyLatest.data.has_recommendation).toBe(false);
      expect(emptyLatest.data.has_pending_recommendation).toBe(false);
    }
    const emptyExplain = executor.execute('explain_workout_recommendation', {});
    expect(emptyExplain.success).toBe(true);
    if (emptyExplain.success) {
      expect(emptyExplain.data.has_recommendation).toBe(false);
    }

    // 1 & 3. Record a pending recommendation and read + explain it
    const pending = makePendingRecommendation('rec-voice-1', 11);
    recordEvaluatedRecommendation(recStorage, pending, 4, NOW_ISO);

    const latest = executor.execute('get_latest_workout_recommendation', {});
    expect(latest.success).toBe(true);
    if (latest.success) {
      expect(latest.data.has_pending_recommendation).toBe(true);
      expect(latest.data.recommendation).toMatchObject({
        recommendation_id: 'rec-voice-1',
        suggested_rep_target: 11,
        status: 'pending_approval',
      });
    }

    const explained = executor.execute('explain_workout_recommendation', {
      recommendation_id: 'rec-voice-1',
    });
    expect(explained.success).toBe(true);
    if (explained.success) {
      expect(explained.data.rationale).toBe(pending.rationale);
      expect(explained.data.supporting_evidence).toEqual(pending.supportingEvidence);
      expect(explained.data.warnings).toEqual(pending.warnings);
    }
  });

  it('4–5. retrieves analytics via POST /api/recommendations/analytics and communicates insufficient evidence cleanly', async () => {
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
      const recStorage = new InMemoryRecommendationStorageAdapter();
      const workoutStorage = new InMemoryWorkoutStorageAdapter();
      const executor = new ActionExecutor({
        getState: () => useAppStore.getState(),
        storage: workoutStorage,
        recommendationStorage: recStorage,
        confirmationGate: new ConfirmationGate(30_000),
        fetchAnalytics: () =>
          fetchRecommendationAnalytics({
            recommendationStorage: recStorage,
            workoutStorage,
            referenceNowIso: NOW_ISO,
            fetchImpl: (input, init) => {
              const url = typeof input === 'string' ? `${baseUrl}${input}` : input;
              return fetch(url, init);
            },
          }),
      });

      // 5. Insufficient / empty analytics
      const emptyAnalytics = await executor.executeAsync('get_recommendation_analytics', {});
      expect(emptyAnalytics.success).toBe(true);
      if (emptyAnalytics.success) {
        expect(emptyAnalytics.data.total_recorded).toBe(0);
        expect(emptyAnalytics.data.acceptance_rate).toBeNull();
        expect(
          (emptyAnalytics.data.effectiveness as { status: string }).status,
        ).toBe('insufficient_evidence');
      }

      // 4. Valid recommendation analytics after recording
      recordEvaluatedRecommendation(
        recStorage,
        makePendingRecommendation('rec-ana-voice-1', 11),
        4,
        NOW_ISO,
      );
      const populatedAnalytics = await executor.executeAsync('get_recommendation_analytics', {});
      expect(populatedAnalytics.success).toBe(true);
      if (populatedAnalytics.success) {
        expect(populatedAnalytics.data.total_recorded).toBe(1);
        expect(populatedAnalytics.data.pending_count).toBe(1);
        expect(populatedAnalytics.data.most_frequent_category).toBe('progression');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('6, 8, 10, 15, 16. enforces confirmation before approval, persists voice resolution and targetReps, and rejects duplicate approvals', () => {
    const mockStorage = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => mockStorage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          mockStorage.set(k, v);
        },
      },
    });

    let nowMs = 10_000;
    const recStorage = new InMemoryRecommendationStorageAdapter();
    recordEvaluatedRecommendation(
      recStorage,
      makePendingRecommendation('rec-app-1', 11),
      4,
      NOW_ISO,
    );

    const gate = new ConfirmationGate(30_000);
    const executor = new ActionExecutor({
      getState: () => useAppStore.getState(),
      storage: new InMemoryWorkoutStorageAdapter(),
      recommendationStorage: recStorage,
      confirmationGate: gate,
      now: () => nowMs,
    });

    // 8. LLM cannot bypass confirmation by passing user_confirmed: true alone
    const unconfirmed = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-app-1',
      user_confirmed: true,
    });
    expect(unconfirmed.success).toBe(false);
    if (!unconfirmed.success) {
      expect(unconfirmed.code).toBe('CONFIRMATION_REQUIRED');
    }
    expect(useAppStore.getState().workout.targetReps).toBe(10);

    // Ambiguous speech cancels pending confirmation
    nowMs += 500;
    expect(gate.evaluateUserTranscript('let me think about it', true, nowMs)).toBe('cancelled');
    const afterAmbiguous = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-app-1',
      user_confirmed: true,
    });
    expect(afterAmbiguous.success).toBe(false);
    expect(useAppStore.getState().workout.targetReps).toBe(10);

    // 6, 15, 16. Explicit confirmation succeeds once, persists resolutionSource='voice' & targetReps
    nowMs += 500;
    expect(gate.evaluateUserTranscript('yes approve', false, nowMs)).toBe('ignored_unrelated');
    expect(gate.evaluateUserTranscript('yes please', true, nowMs)).toBe('confirmed');

    const approved = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-app-1',
      user_confirmed: true,
    });
    expect(approved.success).toBe(true);
    expect(useAppStore.getState().workout.targetReps).toBe(11);
    expect(useAppStore.getState().workout.status).toBe('idle');
    expect(useAppStore.getState().recommendationRevision).toBe(1);
    expect(loadTargetRepsPreference()).toBe(11);
    expect(recStorage.loadRecords()[0].recommendationStatus).toBe('approved');
    expect(recStorage.loadRecords()[0].resolutionSource).toBe('voice');

    // 10. Duplicate approval is rejected
    const duplicate = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-app-1',
      user_confirmed: true,
    });
    expect(duplicate.success).toBe(false);
    if (!duplicate.success) {
      expect(duplicate.code).toBe('RECOMMENDATION_ALREADY_RESOLVED');
    }
  });

  it('7, 9, 11, 17. enforces confirmation before dismissal, preserves targetReps, and rejects duplicate dismissals', () => {
    let nowMs = 20_000;
    const recStorage = new InMemoryRecommendationStorageAdapter();
    recordEvaluatedRecommendation(
      recStorage,
      makePendingRecommendation('rec-dis-1', 12),
      4,
      NOW_ISO,
    );

    const gate = new ConfirmationGate(30_000);
    const executor = new ActionExecutor({
      getState: () => useAppStore.getState(),
      storage: new InMemoryWorkoutStorageAdapter(),
      recommendationStorage: recStorage,
      confirmationGate: gate,
      now: () => nowMs,
    });

    // 9. Rejected without confirmation
    const unconfirmed = executor.execute('dismiss_workout_recommendation', {
      recommendation_id: 'rec-dis-1',
      user_confirmed: true,
    });
    expect(unconfirmed.success).toBe(false);
    if (!unconfirmed.success) {
      expect(unconfirmed.code).toBe('CONFIRMATION_REQUIRED');
    }

    // 7 & 17. Explicit confirmation dismisses with resolutionSource='voice' & keeps target=10
    nowMs += 500;
    expect(gate.evaluateUserTranscript('confirm', true, nowMs)).toBe('confirmed');
    const dismissed = executor.execute('dismiss_workout_recommendation', {
      recommendation_id: 'rec-dis-1',
      user_confirmed: true,
    });
    expect(dismissed.success).toBe(true);
    expect(useAppStore.getState().workout.targetReps).toBe(10);
    expect(useAppStore.getState().recommendationRevision).toBe(1);
    expect(recStorage.loadRecords()[0].recommendationStatus).toBe('dismissed');
    expect(recStorage.loadRecords()[0].resolutionSource).toBe('voice');

    // 11. Duplicate dismissal rejected
    const dupDismiss = executor.execute('dismiss_workout_recommendation', {
      recommendation_id: 'rec-dis-1',
      user_confirmed: true,
    });
    expect(dupDismiss.success).toBe(false);
    if (!dupDismiss.success) {
      expect(dupDismiss.code).toBe('RECOMMENDATION_ALREADY_RESOLVED');
    }
  });

  it('12–14. rejects superseded recommendations, expired confirmations, unknown IDs, and cross-ID confirmation reuse', () => {
    let nowMs = 30_000;
    const recStorage = new InMemoryRecommendationStorageAdapter();
    recordEvaluatedRecommendation(
      recStorage,
      makePendingRecommendation('rec-old', 11),
      4,
      '2026-12-09T10:00:00.000Z',
    );
    recordEvaluatedRecommendation(
      recStorage,
      makePendingRecommendation('rec-new-a', 12),
      5,
      NOW_ISO,
    );

    const gate = new ConfirmationGate(5_000);
    const executor = new ActionExecutor({
      getState: () => useAppStore.getState(),
      storage: new InMemoryWorkoutStorageAdapter(),
      recommendationStorage: recStorage,
      confirmationGate: gate,
      now: () => nowMs,
    });

    // 12. Superseded cannot be approved or dismissed
    const supApprove = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-old',
      user_confirmed: true,
    });
    expect(supApprove.success).toBe(false);
    if (!supApprove.success) expect(supApprove.code).toBe('RECOMMENDATION_SUPERSEDED');

    // 14. Unknown / mismatched IDs rejected cleanly
    const unknownApprove = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'nonexistent-rec',
      user_confirmed: true,
    });
    expect(unknownApprove.success).toBe(false);
    if (!unknownApprove.success) expect(unknownApprove.code).toBe('RECOMMENDATION_NOT_FOUND');

    // Request confirmation for rec-new-a, expire it (13), and re-verify cross-ID isolation (14)
    executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-new-a',
      user_confirmed: true,
    });
    gate.evaluateUserTranscript('yes', true, nowMs + 100);
    nowMs += 10_000; // Past 5000ms TTL
    const expiredRes = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-new-a',
      user_confirmed: true,
    });
    expect(expiredRes.success).toBe(false);
    if (!expiredRes.success) expect(expiredRes.code).toBe('CONFIRMATION_EXPIRED');

    // Grant confirmation strictly for dismiss(rec-new-a) and prove approve(rec-new-a) cannot hijack it
    executor.execute('dismiss_workout_recommendation', {
      recommendation_id: 'rec-new-a',
      user_confirmed: true,
    });
    gate.evaluateUserTranscript('yes', true, nowMs + 100);
    const hijackedAction = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-new-a',
      user_confirmed: true,
    });
    expect(hijackedAction.success).toBe(false);
    if (!hijackedAction.success) expect(hijackedAction.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('18–21. rejects invalid arguments, survives analytics errors without crashing voice or camera, and blocks mid-workout target mutation', async () => {
    // 18. Schema rejection for malformed / missing arguments or arbitrary target injections
    expect(
      validateToolCallArguments('approve_workout_recommendation', {
        recommendation_id: '',
        user_confirmed: true,
      }).ok,
    ).toBe(false);
    expect(
      validateToolCallArguments('dismiss_workout_recommendation', {
        recommendation_id: 'rec-1',
      }).ok,
    ).toBe(false);

    // 20b. Cannot approve target change while workout is actively running
    const recStorage = new InMemoryRecommendationStorageAdapter();
    recordEvaluatedRecommendation(recStorage, makePendingRecommendation('rec-active', 12), 4, NOW_ISO);
    useAppStore.getState().startWorkoutSession(50_000);
    expect(useAppStore.getState().workout.status).toBe('active');

    const executor = new ActionExecutor({
      getState: () => useAppStore.getState(),
      storage: new InMemoryWorkoutStorageAdapter(),
      recommendationStorage: recStorage,
      confirmationGate: new ConfirmationGate(30_000),
      fetchAnalytics: async () => {
        throw new Error('Analytics backend offline');
      },
    });

    const lockedResult = executor.execute('approve_workout_recommendation', {
      recommendation_id: 'rec-active',
      user_confirmed: true,
    });
    expect(lockedResult.success).toBe(false);
    if (!lockedResult.success) {
      expect(lockedResult.code).toBe('WORKOUT_ACTIVE_TARGET_LOCKED');
    }

    // 19 & 21. Analytics API failure over live VoiceSessionManager + WS proxy returns clean error and keeps camera/voice alive
    const sentResponses: unknown[] = [];
    const fakeLiveSession: LiveSessionLike = {
      sendRealtimeInput: () => {},
      sendClientContent: () => {},
      sendToolResponse: (p) => sentResponses.push(p),
      sendContextUpdate: () => {},
      close: () => {},
    };

    const server = createServer();
    const env = loadServerEnv({
      PORT: '8787',
      CLIENT_ORIGIN: 'http://localhost:5173',
      GEMINI_API_KEY: 'test-key-never-exposed',
    });
    const wss = attachVoiceWebSocketServer(server, env, {
      connectLive: async () => fakeLiveSession,
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${VOICE_WS_PATH}`, {
        origin: 'http://localhost:5173',
      });
      await new Promise<void>((resolve) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as { type: string; state?: string };
          if (msg.type === 'status' && msg.state === 'connected') {
            resolve();
          }
        });
      });

      const analyticsFailure = await executor.executeAsync('get_recommendation_analytics', {});
      expect(analyticsFailure.success).toBe(false);
      if (!analyticsFailure.success) {
        expect(analyticsFailure.code).toBe('ANALYTICS_UNAVAILABLE');
      }

      // Camera & workout state completely untouched by analytics failure
      expect(useAppStore.getState().cameraStatus).toBe('active');
      expect(useAppStore.getState().workout.status).toBe('active');
      expect(useAppStore.getState().workout.targetReps).toBe(10);

      // VoiceSessionManager handles async onToolCall cleanly without throwing
      const socket = new MockWebSocket();
      const manager = new VoiceSessionManager(
        {
          onStateChange: () => {},
          onErrorChange: () => {},
          onTranscriptUpdate: () => {},
          onToolCall: (call) => executor.executeAsync(call.name, call.args),
        },
        {
          wsUrl: 'ws://localhost:5173/api/voice/ws',
          createWebSocket: () => socket,
          createAudioIO: () => new MockAudioIO(),
        },
      );
      const conn = manager.connect();
      await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
      socket.emitOpen();
      socket.emitServerMessage({ type: 'status', state: 'connected' });
      await conn;

      socket.emitServerMessage({
        type: 'tool_call',
        id: 'call-analytics-1',
        name: 'get_recommendation_analytics',
        args: {},
      });
      await vi.waitFor(() =>
        expect(socket.sent.some((raw) => raw.includes('"ANALYTICS_UNAVAILABLE"'))).toBe(true),
      );
      await manager.disconnect();
      ws.close();
    } finally {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
