import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialSquatSnapshot } from '../src/stores/appStore';
import {
  computeWorkoutContextSignature,
  extractWorkoutContext,
  type WorkoutStoreSource,
} from '../src/features/agent/workoutContext';
import { WorkoutContextBridge } from '../src/features/agent/workoutContextBridge';
import type { VoiceAudioIO } from '../src/features/voice/voiceAudioClient';
import {
  VoiceSessionManager,
  type VoiceWebSocketLike,
} from '../src/features/voice/voiceSessionManager';
import {
  FORMOS_SYSTEM_INSTRUCTION,
  formatWorkoutContextInstruction,
} from '../server/voiceConfig';
import { parseClientVoiceMessage } from '../server/voiceProtocol';

function makeSource(overrides: Partial<WorkoutStoreSource> = {}): WorkoutStoreSource {
  return {
    workout: { exerciseId: 'bodyweight_squat' },
    cameraStatus: 'idle',
    poseTelemetry: { trackingStatus: 'idle' },
    squatSnapshot: initialSquatSnapshot,
    squatSessionStartedAtMs: null,
    squatSessionEndedAtMs: null,
    squatSessionEpoch: 0,
    ...overrides,
  };
}

describe('Phase 3B.1 WorkoutContext extraction', () => {
  it('handles missing session with explicit idle status and null summary/duration', () => {
    const ctx = extractWorkoutContext(makeSource(), 10_000);
    expect(ctx.sessionId).toBeNull();
    expect(ctx.sessionStatus).toBe('idle');
    expect(ctx.exerciseName).toBe('Bodyweight Squat');
    expect(ctx.validReps).toBe(0);
    expect(ctx.incompleteReps).toBe(0);
    expect(ctx.trackingStatus).toBe('camera_disconnected');
    expect(ctx.sessionDurationSec).toBeNull();
    expect(ctx.sessionSummary).toBeNull();
  });

  it('handles zero repetitions and null metrics cleanly when session is active', () => {
    const ctx = extractWorkoutContext(
      makeSource({
        cameraStatus: 'active',
        poseTelemetry: { trackingStatus: 'tracking' },
        squatSessionStartedAtMs: 10_000,
        squatSnapshot: { ...initialSquatSnapshot, state: 'standing' },
      }),
      14_500,
    );

    expect(ctx.sessionId).toBe('session-10000-0');
    expect(ctx.sessionStatus).toBe('active');
    expect(ctx.validReps).toBe(0);
    expect(ctx.squatState).toBe('standing');
    expect(ctx.currentDepth).toBeNull();
    expect(ctx.averageDepth).toBeNull();
    expect(ctx.latestTempo).toBeNull();
    expect(ctx.averageTempo).toBeNull();
    expect(ctx.latestFormFeedback).toBeNull();
    expect(ctx.trackingStatus).toBe('tracking');
    expect(ctx.sessionDurationSec).toBe(4.5);
    expect(ctx.sessionSummary?.validRepetitions).toBe(0);
  });

  it('extracts completed reps, depth, tempo, form feedback, and completed session summary', () => {
    const ctx = extractWorkoutContext(
      makeSource({
        cameraStatus: 'active',
        poseTelemetry: { trackingStatus: 'tracking' },
        squatSessionStartedAtMs: 1000,
        squatSessionEndedAtMs: 26_000,
        squatSessionEpoch: 2,
        squatSnapshot: {
          ...initialSquatSnapshot,
          state: 'standing',
          validReps: 5,
          incompleteReps: 1,
          totalAttempts: 6,
          currentDepth: 'Deep',
          latestTempo: {
            descentMs: 2000,
            bottomPauseMs: 1000,
            ascentMs: 1000,
            totalMs: 4000,
            notation: '2-1-1',
          },
          completedReps: [
            {
              repNumber: 5,
              timestampMs: 25_000,
              minKneeAngleDeg: 80,
              maxHipDisplacement: 0.2,
              depth: 'Deep',
              tempo: {
                descentMs: 2000,
                bottomPauseMs: 1000,
                ascentMs: 1000,
                totalMs: 4000,
                notation: '2-1-1',
              },
              maxTorsoInclinationDeg: 30,
              maxAsymmetryDeg: 4,
              feedbackIssues: [],
            },
          ],
          liveFeedback: [
            {
              id: 'fb-1',
              code: 'excessive_torso_lean',
              issue: 'Excessive forward torso inclination',
              measurement: 'Torso lean 46° (target <= 42°)',
              severity: 'warning',
              correction: 'Keep your chest lifted.',
              timestampMs: 24_000,
            },
          ],
        },
      }),
      30_000,
    );

    expect(ctx.sessionId).toBe('session-1000-2');
    expect(ctx.sessionStatus).toBe('completed');
    expect(ctx.validReps).toBe(5);
    expect(ctx.incompleteReps).toBe(1);
    expect(ctx.currentDepth).toBe('Deep');
    expect(ctx.averageDepth).toBe('Deep');
    expect(ctx.latestTempo).toBe('2-1-1');
    expect(ctx.averageTempo).toBe('2-1-1');
    expect(ctx.latestFormFeedback?.code).toBe('excessive_torso_lean');
    expect(ctx.sessionDurationSec).toBe(25);
    expect(ctx.sessionSummary?.totalRepetitions).toBe(6);
  });

  it('represents active tracking loss distinctly from camera disconnection', () => {
    const lost = extractWorkoutContext(
      makeSource({
        cameraStatus: 'active',
        poseTelemetry: { trackingStatus: 'tracking_lost' },
        squatSessionStartedAtMs: 1000,
        squatSnapshot: { ...initialSquatSnapshot, state: 'idle', trackingPaused: true },
      }),
      3000,
    );
    expect(lost.trackingStatus).toBe('tracking_lost');
    expect(lost.trackingPaused).toBe(true);

    const disconnected = extractWorkoutContext(
      makeSource({
        cameraStatus: 'idle',
        poseTelemetry: { trackingStatus: 'tracking' },
      }),
      3000,
    );
    expect(disconnected.trackingStatus).toBe('camera_disconnected');
  });
});

describe('Phase 3B.1 WorkoutContextBridge throttling and deduplication', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prevents duplicate updates and throttles rapid changes with trailing flush', () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    let source = makeSource({
      cameraStatus: 'active',
      poseTelemetry: { trackingStatus: 'tracking' },
      squatSessionStartedAtMs: 500,
      squatSnapshot: { ...initialSquatSnapshot, state: 'standing', validReps: 0 },
    });

    const published: number[] = [];
    const bridge = new WorkoutContextBridge({
      throttleMs: 500,
      getSource: () => source,
      onPublish: (ctx) => published.push(ctx.validReps),
      now: () => nowMs,
    });

    // Initial emit on start
    bridge.start(true);
    expect(published).toEqual([0]);

    // Duplicate evaluate without meaningful change -> skipped
    nowMs = 1100;
    expect(bridge.evaluate(false)).toBe(false);
    expect(published).toEqual([0]);

    // Rapid updates within 500ms throttle window -> trailing timer delivers final value
    nowMs = 1200;
    source = {
      ...source,
      squatSnapshot: { ...source.squatSnapshot, state: 'descending', validReps: 1 },
    };
    expect(bridge.evaluate(false)).toBe(false);

    nowMs = 1300;
    source = {
      ...source,
      squatSnapshot: { ...source.squatSnapshot, state: 'standing', validReps: 2 },
    };
    expect(bridge.evaluate(false)).toBe(false);

    nowMs = 1550;
    vi.advanceTimersByTime(350);
    expect(published).toEqual([0, 2]);
    bridge.stop();
  });

  it('ignores sub-5s duration ticks when signature has not meaningfully changed', () => {
    const src = makeSource({
      cameraStatus: 'active',
      poseTelemetry: { trackingStatus: 'tracking' },
      squatSessionStartedAtMs: 1000,
    });

    const sig1 = computeWorkoutContextSignature(extractWorkoutContext(src, 2000));
    const sig2 = computeWorkoutContextSignature(extractWorkoutContext(src, 3500));
    expect(sig1).toBe(sig2);
  });
});

describe('Phase 3B.1 protocol validation, instruction formatting, and manager integration', () => {
  it('validates workout_context messages with Zod and rejects malformed payloads', () => {
    const ctx = extractWorkoutContext(
      makeSource({
        cameraStatus: 'active',
        poseTelemetry: { trackingStatus: 'tracking' },
        squatSessionStartedAtMs: 1000,
        squatSnapshot: { ...initialSquatSnapshot, state: 'standing', validReps: 3 },
      }),
      5000,
    );

    const validParsed = parseClientVoiceMessage(
      JSON.stringify({ type: 'workout_context', context: ctx }),
    );
    expect(validParsed?.type).toBe('workout_context');

    const negativeReps = parseClientVoiceMessage(
      JSON.stringify({
        type: 'workout_context',
        context: { ...ctx, validReps: -2 },
      }),
    );
    expect(negativeReps).toBeNull();

    const invalidState = parseClientVoiceMessage(
      JSON.stringify({
        type: 'workout_context',
        context: { ...ctx, squatState: 'jumping_jacks' },
      }),
    );
    expect(invalidState).toBeNull();

    const formatted = formatWorkoutContextInstruction(
      FORMOS_SYSTEM_INSTRUCTION,
      validParsed?.type === 'workout_context' ? validParsed.context : ctx,
    );
    expect(formatted).toContain('[LIVE WORKOUT CONTEXT]');
    expect(formatted).toContain('valid_reps: 3');
    expect(formatted).toContain('squat_state: standing');
    expect(formatted).toContain('Never invent repetitions');
  });

  it('sends workout_context through VoiceSessionManager only while connected', async () => {
    const sentFrames: string[] = [];
    const mockWs: VoiceWebSocketLike = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send: (d) => sentFrames.push(d),
      close: () => {
        mockWs.readyState = 3;
      },
    };
    const mockAudio: VoiceAudioIO = {
      requestAndPrepare: async () => undefined,
      startCapture: async () => undefined,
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
      },
      {
        createWebSocket: () => mockWs,
        createAudioIO: () => mockAudio,
      },
    );

    const ctx = extractWorkoutContext(makeSource(), 1000);
    // Disconnected -> returns false, sends nothing
    expect(manager.sendWorkoutContext(ctx)).toBe(false);
    expect(sentFrames).toHaveLength(0);

    const p = manager.connect();
    await vi.waitFor(() => expect(mockWs.onmessage).not.toBeNull());
    mockWs.onopen?.();
    mockWs.onmessage?.({ data: JSON.stringify({ type: 'status', state: 'connected' }) });
    await p;

    expect(manager.sendWorkoutContext(ctx)).toBe(true);
    expect(JSON.parse(sentFrames[0])).toMatchObject({ type: 'workout_context' });

    await manager.disconnect();
  });
});
