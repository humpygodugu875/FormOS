import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { ActionExecutor } from '../src/features/agent/actionExecutor';
import { ConfirmationGate } from '../src/features/agent/confirmationGate';
import {
  REGISTERED_TOOL_NAMES,
  validateToolCallArguments,
} from '../src/features/agent/toolSchemas';
import type { VoiceAudioIO } from '../src/features/voice/voiceAudioClient';
import {
  VoiceSessionManager,
  type VoiceWebSocketLike,
} from '../src/features/voice/voiceSessionManager';
import {
  InMemoryWorkoutStorageAdapter,
  type StoredWorkoutSession,
  type WorkoutStorageAdapter,
} from '../src/services/workoutStorage';
import { initialSquatSnapshot, useAppStore } from '../src/stores/appStore';
import { loadServerEnv } from '../server/env';
import { FORMOS_SYSTEM_INSTRUCTION } from '../server/voiceConfig';
import {
  attachVoiceWebSocketServer,
  VOICE_WS_PATH,
  type LiveSessionConnector,
  type LiveSessionLike,
} from '../server/voiceSocket';
import { FORMOS_FUNCTION_DECLARATIONS } from '../server/voiceTools';

function resetStoreForTest(options: { cameraActive?: boolean; validReps?: number } = {}) {
  const { cameraActive = true, validReps = 0 } = options;
  useAppStore.setState({
    cameraStatus: cameraActive ? 'active' : 'idle',
    poseEngine: { modelStatus: cameraActive ? 'ready' : 'uninitialized', delegate: 'GPU' },
    poseTelemetry: {
      detectedPeople: cameraActive ? 1 : 0,
      averageVisibility: cameraActive ? 0.9 : null,
      fps: cameraActive ? 25 : 0,
      inferenceMs: cameraActive ? 12 : 0,
      trackingStatus: cameraActive ? 'tracking' : 'idle',
    },
    workout: {
      status: 'idle',
      exerciseId: 'bodyweight_squat',
      currentSet: 1,
      targetReps: 10,
      completedReps: validReps,
      restRemainingSeconds: 0,
      startedAtIso: null,
      elapsedSeconds: 0,
    },
    squatSnapshot: {
      ...initialSquatSnapshot,
      state: cameraActive ? 'standing' : 'idle',
      validReps,
      completedReps:
        validReps > 0
          ? [
              {
                repNumber: validReps,
                timestampMs: 5000,
                minKneeAngleDeg: 82,
                maxHipDisplacement: 0.18,
                depth: 'Deep',
                tempo: {
                  descentMs: 2000,
                  bottomPauseMs: 1000,
                  ascentMs: 1000,
                  totalMs: 4000,
                  notation: '2-1-1',
                },
                maxTorsoInclinationDeg: 25,
                maxAsymmetryDeg: 3,
                feedbackIssues: [],
              },
            ]
          : [],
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
  });
}

function makeExecutor(
  storage: WorkoutStorageAdapter = new InMemoryWorkoutStorageAdapter(),
  nowFn = () => 10_000,
) {
  const gate = new ConfirmationGate(30_000);
  const executor = new ActionExecutor({
    getState: () => useAppStore.getState(),
    storage,
    confirmationGate: gate,
    now: nowFn,
  });
  return { executor, gate, storage };
}

describe('Phase 3B.2 A — Tool registry & Zod validation', () => {
  it('registers all required tools in schemas and Gemini declarations', () => {
    expect(REGISTERED_TOOL_NAMES).toHaveLength(13);
    expect(FORMOS_FUNCTION_DECLARATIONS.map((d) => d.name)).toEqual(
      expect.arrayContaining([...REGISTERED_TOOL_NAMES]),
    );
  });

  it('rejects unknown tools, missing required args, and invalid types', () => {
    const unknown = validateToolCallArguments('delete_everything', {});
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('UNKNOWN_TOOL');

    const badWorkout = validateToolCallArguments('start_workout', {
      workout_type: 'pushup',
      user_confirmed: true,
    });
    expect(badWorkout.ok).toBe(false);
    if (!badWorkout.ok) expect(badWorkout.error.code).toBe('INVALID_ARGUMENTS');

    const missingConfirmed = validateToolCallArguments('end_workout', {});
    expect(missingConfirmed.ok).toBe(false);

    const badLimit = validateToolCallArguments('get_workout_history', { limit: 25 });
    expect(badLimit.ok).toBe(false);

    const validPauseNoReason = validateToolCallArguments('pause_workout', {});
    expect(validPauseNoReason.ok).toBe(true);
    const validPauseWithReason = validateToolCallArguments('pause_workout', {
      reason: 'catching breath',
    });
    expect(validPauseWithReason.ok).toBe(true);
  });
});

describe('Phase 3B.2 B & E — Workout lifecycle & confirmation enforcement', () => {
  it('enforces start confirmation, prevents duplicate starts, and requires active tracking', () => {
    let now = 10_000;
    resetStoreForTest({ cameraActive: false });
    const { executor, gate } = makeExecutor(new InMemoryWorkoutStorageAdapter(), () => now);

    // Camera inactive -> TRACKING_UNAVAILABLE
    const noCam = executor.execute('start_workout', {
      workout_type: 'squat',
      user_confirmed: true,
    });
    expect(noCam.success).toBe(false);
    if (!noCam.success) expect(noCam.code).toBe('TRACKING_UNAVAILABLE');

    // Camera active, but no app confirmation yet (even if LLM passed user_confirmed=true!)
    resetStoreForTest({ cameraActive: true });
    const unconfirmed = executor.execute('start_workout', {
      workout_type: 'squat',
      user_confirmed: true,
    });
    expect(unconfirmed.success).toBe(false);
    if (!unconfirmed.success) expect(unconfirmed.code).toBe('CONFIRMATION_REQUIRED');
    expect(useAppStore.getState().workout.status).toBe('idle');

    // Unrelated speech must NOT authorize
    now += 1000;
    expect(gate.evaluateUserTranscript('what is the weather', true, now)).toBe('cancelled');
    const afterUnrelated = executor.execute('start_workout', {
      workout_type: 'squat',
      user_confirmed: true,
    });
    expect(afterUnrelated.success).toBe(false);

    // Explicit yes authorizes once
    now += 1000;
    expect(gate.evaluateUserTranscript('yes, go ahead', true, now)).toBe('confirmed');
    const started = executor.execute('start_workout', {
      workout_type: 'squat',
      user_confirmed: true,
    });
    expect(started.success).toBe(true);
    if (started.success) {
      expect(started.data.status).toBe('active');
      expect(typeof started.data.session_id).toBe('string');
    }

    // Starting twice fails without duplicate session
    const duplicate = executor.execute('start_workout', {
      workout_type: 'squat',
      user_confirmed: true,
    });
    expect(duplicate.success).toBe(false);
    if (!duplicate.success) expect(duplicate.code).toBe('WORKOUT_ALREADY_ACTIVE');
  });

  it('pauses, preserves reps, requires confirmation to resume, and guards stale session calls', () => {
    let now = 20_000;
    resetStoreForTest({ cameraActive: true });
    const { executor, gate } = makeExecutor(new InMemoryWorkoutStorageAdapter(), () => now);

    // Pause when idle fails
    const pauseIdle = executor.execute('pause_workout', {});
    expect(pauseIdle.success).toBe(false);
    if (!pauseIdle.success) expect(pauseIdle.code).toBe('WORKOUT_NOT_FOUND');

    // Start workout
    executor.execute('start_workout', { workout_type: 'squat', user_confirmed: false });
    gate.evaluateUserTranscript('yes', true, now);
    executor.execute('start_workout', { workout_type: 'squat', user_confirmed: true });

    const originalSessionId = useAppStore.getState().workoutSessionId;
    useAppStore.getState().setSquatSnapshot({
      ...initialSquatSnapshot,
      state: 'standing',
      validReps: 5,
    });

    // Pause succeeds and preserves reps
    now += 5000;
    const paused = executor.execute('pause_workout', { reason: 'water break' });
    expect(paused.success).toBe(true);
    expect(useAppStore.getState().workout.status).toBe('paused');
    expect(useAppStore.getState().squatSnapshot.validReps).toBe(5);

    // Pausing twice fails
    const pauseAgain = executor.execute('pause_workout', {});
    expect(pauseAgain.success).toBe(false);
    if (!pauseAgain.success) expect(pauseAgain.code).toBe('WORKOUT_ALREADY_PAUSED');

    // Stale session mismatch rejected
    const stale = executor.execute(
      'resume_workout',
      { user_confirmed: true },
      { expectedSessionId: 'old-session-id' },
    );
    expect(stale.success).toBe(false);
    if (!stale.success) expect(stale.code).toBe('SESSION_MISMATCH');

    // Resume requires confirmation and preserves sessionId + reps
    const resumeUnconfirmed = executor.execute('resume_workout', { user_confirmed: false });
    expect(resumeUnconfirmed.success).toBe(false);
    if (!resumeUnconfirmed.success) expect(resumeUnconfirmed.code).toBe('CONFIRMATION_REQUIRED');

    // Confirmation cannot be used for end_workout instead!
    gate.evaluateUserTranscript('yes', true, now);
    const wrongAction = executor.execute('end_workout', { user_confirmed: true });
    expect(wrongAction.success).toBe(false);
    if (!wrongAction.success) expect(wrongAction.code).toBe('CONFIRMATION_REQUIRED');

    // Re-request resume, confirm, and execute
    executor.execute('resume_workout', { user_confirmed: false });
    gate.evaluateUserTranscript('yes', true, now);
    const resumed = executor.execute('resume_workout', { user_confirmed: true });
    expect(resumed.success).toBe(true);
    expect(useAppStore.getState().workout.status).toBe('active');
    expect(useAppStore.getState().workoutSessionId).toBe(originalSessionId);
    expect(useAppStore.getState().squatSnapshot.validReps).toBe(5);

    // Resuming already active workout fails
    const resumeActive = executor.execute('resume_workout', { user_confirmed: true });
    expect(resumeActive.success).toBe(false);
    if (!resumeActive.success) expect(resumeActive.code).toBe('WORKOUT_NOT_PAUSED');
  });

  it('rejects expired confirmations and prevents duplicate end_workout summaries', () => {
    let now = 50_000;
    resetStoreForTest({ cameraActive: true });
    const storage = new InMemoryWorkoutStorageAdapter();
    const { executor, gate } = makeExecutor(storage, () => now);

    // Start workout
    executor.execute('start_workout', { workout_type: 'squat', user_confirmed: false });
    gate.evaluateUserTranscript('yes', true, now);
    executor.execute('start_workout', { workout_type: 'squat', user_confirmed: true });

    // Request end_workout -> confirmation pending
    const endAsk = executor.execute('end_workout', { user_confirmed: false });
    expect(endAsk.success).toBe(false);
    if (!endAsk.success) expect(endAsk.code).toBe('CONFIRMATION_REQUIRED');

    // Advance past 30s TTL -> expired!
    now += 35_000;
    const endExpired = executor.execute('end_workout', { user_confirmed: true });
    expect(endExpired.success).toBe(false);
    if (!endExpired.success) expect(endExpired.code).toBe('CONFIRMATION_EXPIRED');

    // Confirm properly and end workout
    executor.execute('end_workout', { user_confirmed: false });
    gate.evaluateUserTranscript('confirm', true, now);
    const ended = executor.execute('end_workout', { user_confirmed: true });
    expect(ended.success).toBe(true);
    expect(storage.loadSessions()).toHaveLength(1);

    // Ending repeatedly does not duplicate summary
    const endAgain = executor.execute('end_workout', { user_confirmed: true });
    expect(endAgain.success).toBe(false);
    if (!endAgain.success) expect(endAgain.code).toBe('WORKOUT_NOT_ACTIVE');
    expect(storage.loadSessions()).toHaveLength(1);
  });
});

describe('Phase 3B.2 C & D — Read-only tools & workout notes', () => {
  it('returns real status, history within limit, and personal records without mutating state', () => {
    const saved: StoredWorkoutSession[] = [
      {
        id: 's-1',
        timestampIso: '2026-12-10T10:00:00Z',
        workoutType: 'squat',
        validReps: 8,
        incompleteReps: 1,
        totalRepetitions: 9,
        durationSec: 40,
        averageTempoNotation: '2-1-1',
        averageRepDurationSec: 4,
        averageDepth: 'Moderate',
        feedbackFrequency: {
          excessive_torso_lean: 0,
          knee_alignment_deviation: 0,
          left_right_asymmetry: 0,
          incomplete_depth: 1,
          unstable_tracking: 0,
        },
        status: 'completed',
        notes: [],
      },
      {
        id: 's-2',
        timestampIso: '2026-12-10T11:00:00Z',
        workoutType: 'squat',
        validReps: 12,
        incompleteReps: 0,
        totalRepetitions: 12,
        durationSec: 55,
        averageTempoNotation: '2-1-2',
        averageRepDurationSec: 5,
        averageDepth: 'Deep',
        feedbackFrequency: {
          excessive_torso_lean: 0,
          knee_alignment_deviation: 0,
          left_right_asymmetry: 0,
          incomplete_depth: 0,
          unstable_tracking: 0,
        },
        status: 'completed',
        notes: [],
      },
    ];

    resetStoreForTest({ cameraActive: true, validReps: 4 });
    useAppStore.getState().startSquatSessionIfIdle(1000);
    const { executor } = makeExecutor(new InMemoryWorkoutStorageAdapter(saved), () => 6000);

    const status = executor.execute('get_workout_status', {});
    expect(status.success).toBe(true);
    if (status.success) {
      expect(status.data.valid_reps).toBe(4);
      expect(status.data.workout_status).toBe('active');
    }

    const history = executor.execute('get_workout_history', { limit: 1 });
    expect(history.success).toBe(true);
    if (history.success) {
      expect(history.data.count).toBe(1);
    }

    const prReps = executor.execute('get_personal_records', { metric: 'max_repetitions' });
    expect(prReps.success).toBe(true);
    if (prReps.success) {
      expect(prReps.data.hasRecord).toBe(true);
      expect(prReps.data.value).toBe(12);
    }

    const prDepth = executor.execute('get_personal_records', { metric: 'best_squat_depth' });
    expect(prDepth.success).toBe(true);
    if (prDepth.success) {
      expect(prDepth.data.value).toBe('Deep');
    }

    // Empty storage reports no records honestly
    const emptyExec = makeExecutor(new InMemoryWorkoutStorageAdapter([])).executor;
    const noPr = emptyExec.execute('get_personal_records', { metric: 'max_repetitions' });
    expect(noPr.success).toBe(true);
    if (noPr.success) expect(noPr.data.hasRecord).toBe(false);
  });

  it('saves valid notes without overwriting, rejects empty/overlong notes, and reports storage failures', () => {
    resetStoreForTest({ cameraActive: true });
    useAppStore.getState().startSquatSessionIfIdle(1000);
    const sessionId = useAppStore.getState().workoutSessionId!;
    const storage = new InMemoryWorkoutStorageAdapter();
    const { executor, gate } = makeExecutor(storage, () => 2000);

    // Empty and overlong rejected
    expect(executor.execute('save_workout_note', { note: '   ' }).success).toBe(false);
    expect(executor.execute('save_workout_note', { note: 'x'.repeat(301) }).success).toBe(false);

    // Mismatched session rejected
    const mismatch = executor.execute('save_workout_note', {
      note: 'Good depth',
      session_id: 'unrelated-session',
    });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) expect(mismatch.code).toBe('SESSION_MISMATCH');

    // Append two notes without overwriting
    expect(executor.execute('save_workout_note', { note: 'Felt strong' }).success).toBe(true);
    expect(executor.execute('save_workout_note', { note: 'Slowed last 2 reps' }).success).toBe(true);
    expect(useAppStore.getState().currentSessionNotes).toEqual([
      'Felt strong',
      'Slowed last 2 reps',
    ]);

    // End workout persists both notes
    executor.execute('end_workout', { user_confirmed: false });
    gate.evaluateUserTranscript('yes', true, 2000);
    const ended = executor.execute('end_workout', { user_confirmed: true });
    expect(ended.success).toBe(true);
    expect(storage.loadSessions().find((s) => s.id === sessionId)?.notes).toEqual([
      'Felt strong',
      'Slowed last 2 reps',
    ]);

    // Storage failure reported honestly without discarding in-memory summary
    const failingStorage: WorkoutStorageAdapter = {
      loadSessions: () => [],
      saveSession: () => {
        throw new Error('QuotaExceededError');
      },
      appendSessionNote: () => {
        throw new Error('QuotaExceededError');
      },
    };
    resetStoreForTest({ cameraActive: true });
    useAppStore.getState().startSquatSessionIfIdle(3000);
    const failExec = makeExecutor(failingStorage, () => 4000);
    failExec.executor.execute('end_workout', { user_confirmed: false });
    failExec.gate.evaluateUserTranscript('yes', true, 4000);
    const failEnd = failExec.executor.execute('end_workout', { user_confirmed: true });
    expect(failEnd.success).toBe(false);
    if (!failEnd.success) expect(failEnd.code).toBe('PERSISTENCE_FAILED');
    expect(useAppStore.getState().workout.status).toBe('completed');
  });
});

describe('Phase 3B.2 F — Gemini Live backend & frontend tool integration (mocked)', () => {
  it('registers declarations, relays valid tool calls/responses, rejects unknown/stale tool results, and keeps audio flowing', async () => {
    let capturedConfigTools: unknown = null;
    const liveHolder: {
      callbacks: Parameters<LiveSessionConnector>[0]['callbacks'] | null;
    } = { callbacks: null };
    const sentToolResponses: unknown[] = [];
    const sentAudioInputs: unknown[] = [];

    const mockLiveSession: LiveSessionLike = {
      sendRealtimeInput: (p) => sentAudioInputs.push(p),
      sendClientContent: () => undefined,
      sendToolResponse: (p) => sentToolResponses.push(p),
      sendContextUpdate: () => undefined,
      close: () => undefined,
    };

    const server = createServer();
    const env = loadServerEnv({
      PORT: '8787',
      CLIENT_ORIGIN: 'http://localhost:5173',
      GEMINI_API_KEY: 'test-key-not-real',
    });

    const wss = attachVoiceWebSocketServer(server, env, {
      connectLive: async (params) => {
        capturedConfigTools = params.config.tools;
        liveHolder.callbacks = params.callbacks;
        setTimeout(() => {
          params.callbacks.onmessage({ setupComplete: {} } as never);
        }, 5);
        return mockLiveSession;
      },
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    resetStoreForTest({ cameraActive: true, validReps: 3 });
    useAppStore.getState().startSquatSessionIfIdle(1000);
    const { executor } = makeExecutor(new InMemoryWorkoutStorageAdapter(), () => 5000);

    const mockAudio: VoiceAudioIO = {
      requestAndPrepare: async () => undefined,
      startCapture: async (cb) => {
        cb('AQID');
      },
      enqueuePlayback: () => undefined,
      clearPlayback: () => undefined,
      setPlaybackChangeHandler: () => undefined,
      stop: async () => undefined,
    };

    const manager = new VoiceSessionManager(
      {
        onStateChange: () => undefined,
        onErrorChange: () => undefined,
        onTranscriptUpdate: () => undefined,
        onToolCall: (call) => executor.execute(call.name, call.args),
      },
      {
        wsUrl: `ws://127.0.0.1:${port}${VOICE_WS_PATH}`,
        createWebSocket: (url) =>
          new WebSocket(url, { origin: 'http://localhost:5173' }) as unknown as VoiceWebSocketLike,
        createAudioIO: () => mockAudio,
      },
    );

    try {
      expect(await manager.connect()).toBe(true);
      expect(Array.isArray(capturedConfigTools)).toBe(true);
      expect(FORMOS_SYSTEM_INSTRUCTION).toContain('start_workout');

      // Audio streaming preserved
      await vi.waitFor(() => expect(sentAudioInputs.length).toBeGreaterThanOrEqual(1));

      // Gemini sends 1 unknown tool + 1 valid read tool + 1 failing tool call
      liveHolder.callbacks?.onmessage({
        toolCall: {
          functionCalls: [
            { id: 'c-unknown', name: 'hack_system', args: {} },
            { id: 'c-status', name: 'get_workout_status', args: {} },
            { id: 'c-resume-err', name: 'resume_workout', args: { user_confirmed: true } },
          ],
        },
      } as never);

      await vi.waitFor(() => expect(sentToolResponses).toHaveLength(3));

      const flat = sentToolResponses.flatMap(
        (r) => (r as { functionResponses: Array<{ id: string; response: Record<string, unknown> }> }).functionResponses,
      );
      expect(flat.find((x) => x.id === 'c-unknown')?.response).toHaveProperty('error');
      expect(
        (flat.find((x) => x.id === 'c-status')?.response.output as { data: { valid_reps: number } })
          .data.valid_reps,
      ).toBe(3);
      expect(flat.find((x) => x.id === 'c-resume-err')?.response).toHaveProperty('error');

      // Session remains alive and listening after tool failures
      expect(manager.getState()).toBe('listening');

      await manager.disconnect();
    } finally {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
