import { createServer } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type {
  CoachingCategory,
  CoachingDecisionEvent,
  CoachingEventType,
  CoachingSeverity,
} from '../src/engines/coachingTypes';
import { ConfirmationGate } from '../src/features/agent/confirmationGate';
import type { VoiceAudioIO } from '../src/features/voice/voiceAudioClient';
import { VoiceCoachingDispatcher } from '../src/features/voice/voiceCoachingDispatcher';
import {
  VoiceSessionManager,
  type VoiceWebSocketLike,
} from '../src/features/voice/voiceSessionManager';
import type {
  ClientCoachingCue,
  ClientVoiceMessage,
} from '../src/features/voice/voiceTypes';
import {
  loadSpokenCoachingPreference,
  saveSpokenCoachingPreference,
  useAppStore,
} from '../src/stores/appStore';
import { loadServerEnv } from '../server/env';
import { FORMOS_SYSTEM_INSTRUCTION, formatCoachingCuePrompt } from '../server/voiceConfig';
import { parseClientVoiceMessage } from '../server/voiceProtocol';
import {
  attachVoiceWebSocketServer,
  VOICE_WS_PATH,
  type LiveSessionLike,
} from '../server/voiceSocket';

let eventSeq = 0;

function makeCoachingEvent(
  overrides: Partial<CoachingDecisionEvent> = {},
): CoachingDecisionEvent {
  eventSeq += 1;
  return {
    id: `coach-evt-${eventSeq}`,
    type: 'shallow_depth',
    category: 'form_correction',
    severity: 'warning',
    priority: 2,
    timestampMs: 1_000 + eventSeq * 10,
    message: 'Try lowering slightly deeper when comfortable.',
    measuredValue: 112,
    confidence: 0.9,
    repNumber: 3,
    sessionId: 'session-1',
    ...overrides,
  };
}

function createDispatcherHarness(
  options: {
    nowStartMs?: number;
    maxQueueSize?: number;
    minSpeechGapMs?: number;
    cooldownsMs?: Partial<Record<CoachingEventType, number>>;
    sendResult?: boolean;
  } = {},
) {
  let nowMs = options.nowStartMs ?? 10_000;
  const sentCues: ClientCoachingCue[] = [];
  const deliveredEvents: CoachingDecisionEvent[] = [];
  const diagnostics: Array<{ level: 'info' | 'warn' | 'error'; message: string }> = [];
  let interruptCount = 0;
  let nextSendResult = options.sendResult ?? true;

  const dispatcher = new VoiceCoachingDispatcher({
    maxQueueSize: options.maxQueueSize,
    minSpeechGapMs: options.minSpeechGapMs ?? 2_000,
    cooldownsMs: options.cooldownsMs,
    now: () => nowMs,
    sendCue: (cue) => {
      if (!nextSendResult) {
        return false;
      }
      sentCues.push(cue);
      return true;
    },
    interruptPlayback: () => {
      interruptCount += 1;
    },
    onDelivered: (event) => {
      deliveredEvents.push(event);
    },
    onDiagnostic: (level, message) => {
      diagnostics.push({ level, message });
    },
  });

  dispatcher.syncLifecycle({
    sessionId: 'session-1',
    workoutStatus: 'active',
    spokenCoachingEnabled: true,
    voiceStatus: 'listening',
  });

  return {
    dispatcher,
    sentCues,
    deliveredEvents,
    diagnostics,
    getInterruptCount: () => interruptCount,
    advanceTime: (ms: number) => {
      nowMs += ms;
    },
    setSendResult: (val: boolean) => {
      nextSendResult = val;
    },
  };
}

class MockWebSocket implements VoiceWebSocketLike {
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  sent: ClientVoiceMessage[] = [];

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientVoiceMessage);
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
  clearedCount = 0;
  async requestAndPrepare(): Promise<void> {}
  async startCapture(): Promise<void> {}
  enqueuePlayback(): void {}
  clearPlayback(): void {
    this.clearedCount += 1;
  }
  setPlaybackChangeHandler(): void {}
  async stop(): Promise<void> {}
}

describe('Phase 3C.2 — VoiceCoachingDispatcher & Real-Time Voice Coaching', () => {
  beforeEach(() => {
    eventSeq = 0;
    useAppStore.getState().resetSquatSession(Date.now());
    useAppStore.getState().setSpokenCoachingEnabled(true);
    useAppStore.getState().setCoachingEnabled(true);
  });

  it('1. delivers a valid shallow-depth coaching event to an active voice session', () => {
    const { dispatcher, sentCues, deliveredEvents } = createDispatcherHarness();
    const evt = makeCoachingEvent({
      type: 'shallow_depth',
      category: 'form_correction',
      severity: 'warning',
      priority: 2,
    });

    const accepted = dispatcher.enqueue(evt);

    expect(accepted).toBe(true);
    expect(sentCues).toHaveLength(1);
    expect(sentCues[0]).toMatchObject({
      cueId: evt.id,
      eventType: 'shallow_depth',
      category: 'form_correction',
      severity: 'warning',
      message: evt.message,
      sessionId: 'session-1',
    });
    expect(deliveredEvents).toEqual([evt]);
  });

  it('2. delivers a valid positive reinforcement coaching event', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();
    const evt = makeCoachingEvent({
      type: 'positive_reinforcement',
      category: 'reinforcement',
      severity: 'info',
      priority: 5,
      message: 'Great squat depth and steady control.',
    });

    const accepted = dispatcher.enqueue(evt);

    expect(accepted).toBe(true);
    expect(sentCues).toHaveLength(1);
    expect(sentCues[0].eventType).toBe('positive_reinforcement');
    expect(sentCues[0].message).toContain('Great squat depth');
  });

  it('3. deduplicates repeated identical events by ID and within dedup window', () => {
    const { dispatcher, sentCues, advanceTime } = createDispatcherHarness();
    const evt1 = makeCoachingEvent({ id: 'dup-id-1', type: 'excessive_torso_lean', repNumber: 4 });
    const evt1SameId = makeCoachingEvent({ id: 'dup-id-1', type: 'excessive_torso_lean', repNumber: 4 });
    const evtSamePayload = makeCoachingEvent({
      id: 'dup-id-2',
      type: 'excessive_torso_lean',
      repNumber: 4,
      message: evt1.message,
    });

    expect(dispatcher.enqueue(evt1)).toBe(true);
    expect(dispatcher.enqueue(evt1SameId)).toBe(false);
    advanceTime(500);
    expect(dispatcher.enqueue(evtSamePayload)).toBe(false);
    expect(sentCues).toHaveLength(1);
  });

  it('4. enforces per-event cooldowns while allowing severity escalation bypass', () => {
    const { dispatcher, sentCues, advanceTime } = createDispatcherHarness({
      minSpeechGapMs: 0,
      cooldownsMs: { excessive_torso_lean: 10_000 },
    });

    // First warning delivers immediately
    expect(
      dispatcher.enqueue(
        makeCoachingEvent({
          type: 'excessive_torso_lean',
          severity: 'warning',
          repNumber: 1,
        }),
      ),
    ).toBe(true);

    // Same severity 2s later is suppressed by 10s cooldown
    advanceTime(2_000);
    expect(
      dispatcher.enqueue(
        makeCoachingEvent({
          type: 'excessive_torso_lean',
          severity: 'warning',
          repNumber: 2,
          message: 'Torso lean still above target.',
        }),
      ),
    ).toBe(false);
    expect(sentCues).toHaveLength(1);

    // Escalation to critical bypasses remaining cooldown
    advanceTime(1_000);
    expect(
      dispatcher.enqueue(
        makeCoachingEvent({
          type: 'excessive_torso_lean',
          severity: 'critical',
          priority: 1,
          repNumber: 3,
          message: 'Keep your chest upright; forward lean is very steep.',
        }),
      ),
    ).toBe(true);
    expect(sentCues).toHaveLength(2);
    expect(sentCues[1].severity).toBe('critical');

    // Non-escalated warning delivers after cooldown elapses
    advanceTime(11_000);
    expect(
      dispatcher.enqueue(
        makeCoachingEvent({
          type: 'excessive_torso_lean',
          severity: 'warning',
          repNumber: 6,
          message: 'Watch chest position on descent.',
        }),
      ),
    ).toBe(true);
    expect(sentCues).toHaveLength(3);
  });

  it('5. prioritizes higher-priority corrections ahead of lower-priority praise and milestones', () => {
    const { dispatcher, sentCues, advanceTime } = createDispatcherHarness({
      minSpeechGapMs: 1_000,
    });

    // Pause automatic delivery by placing Gemini in speaking state while cues queue up
    dispatcher.syncLifecycle({ voiceStatus: 'speaking' });

    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'workout_milestone',
        category: 'milestone',
        severity: 'info',
        priority: 6,
        message: 'Five reps completed!',
      }),
    );
    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'positive_reinforcement',
        category: 'reinforcement',
        severity: 'info',
        priority: 5,
        message: 'Consistent depth!',
      }),
    );
    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'knee_alignment',
        category: 'form_correction',
        severity: 'warning',
        priority: 2,
        message: 'Keep your knees aligned over your toes.',
      }),
    );

    expect(dispatcher.getQueuedTypes()).toEqual([
      'knee_alignment',
      'positive_reinforcement',
      'workout_milestone',
    ]);

    // When Gemini returns to listening, highest priority flushes first
    dispatcher.syncLifecycle({ voiceStatus: 'listening' });
    expect(sentCues.map((c) => c.eventType)).toEqual(['knee_alignment']);

    advanceTime(1_100);
    dispatcher.flush();
    expect(sentCues.map((c) => c.eventType)).toEqual([
      'knee_alignment',
      'positive_reinforcement',
    ]);
  });

  it('6. prevents overlapping speech for normal events when speaking, but interrupts for critical cues', () => {
    const { dispatcher, sentCues, getInterruptCount } = createDispatcherHarness({
      minSpeechGapMs: 0,
    });

    // Normal reinforcement delivered while listening
    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'positive_reinforcement',
        category: 'reinforcement',
        severity: 'info',
        priority: 5,
      }),
    );
    expect(sentCues).toHaveLength(1);

    // Gemini starts speaking; normal warning waits in queue without overlap
    dispatcher.syncLifecycle({ voiceStatus: 'speaking' });
    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'inconsistent_tempo',
        category: 'tempo',
        severity: 'warning',
        priority: 4,
        message: 'Keep your tempo steady.',
      }),
    );
    expect(sentCues).toHaveLength(1);
    expect(dispatcher.getQueueSize()).toBe(1);
    expect(getInterruptCount()).toBe(0);

    // Critical safety cue triggers interruptPlayback and dispatches immediately
    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'excessive_torso_lean',
        category: 'form_correction',
        severity: 'critical',
        priority: 1,
        message: 'Stand tall — avoid rounding forward.',
      }),
    );
    expect(getInterruptCount()).toBe(1);
    expect(sentCues).toHaveLength(2);
    expect(sentCues[1].interrupt).toBe(true);
    expect(sentCues[1].severity).toBe('critical');
  });

  it('7. suppresses delivery when spoken coaching is disabled without affecting CoachingDecisionEngine state', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();
    dispatcher.syncLifecycle({ spokenCoachingEnabled: false });

    const evt = makeCoachingEvent({ type: 'shallow_depth' });
    expect(dispatcher.enqueue(evt)).toBe(false);
    expect(sentCues).toHaveLength(0);

    // Verify Zustand coachingEnabled remains independent from spokenCoachingEnabled
    useAppStore.getState().setSpokenCoachingEnabled(false);
    expect(useAppStore.getState().spokenCoachingEnabled).toBe(false);
    expect(useAppStore.getState().coachingEnabled).toBe(true);

    // Re-enabling spoken coaching must NOT replay suppressed/old events
    dispatcher.syncLifecycle({ spokenCoachingEnabled: true });
    expect(dispatcher.getQueueSize()).toBe(0);
    expect(sentCues).toHaveLength(0);

    // New events after re-enabling deliver normally
    expect(dispatcher.enqueue(makeCoachingEvent({ type: 'workout_milestone', category: 'milestone', severity: 'info', priority: 6 }))).toBe(true);
    expect(sentCues).toHaveLength(1);
  });

  it('8. blocks delivery and clears queued cues when workout is paused', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();
    dispatcher.syncLifecycle({ voiceStatus: 'speaking' });
    dispatcher.enqueue(makeCoachingEvent({ type: 'shallow_depth' }));
    expect(dispatcher.getQueueSize()).toBe(1);

    // Pausing clears queue and rejects new coaching events
    dispatcher.syncLifecycle({ workoutStatus: 'paused', voiceStatus: 'listening' });
    expect(dispatcher.getQueueSize()).toBe(0);
    expect(dispatcher.enqueue(makeCoachingEvent({ type: 'positive_reinforcement', category: 'reinforcement', severity: 'info', priority: 5 }))).toBe(false);
    expect(sentCues).toHaveLength(0);

    // Resuming allows new events (does not replay paused ones)
    dispatcher.syncLifecycle({ workoutStatus: 'active' });
    expect(sentCues).toHaveLength(0);
    expect(dispatcher.enqueue(makeCoachingEvent({ type: 'knee_alignment', repNumber: 8 }))).toBe(true);
    expect(sentCues).toHaveLength(1);
  });

  it('9. clears pending events when workout ends and rejects stale events across sessions', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();
    dispatcher.syncLifecycle({ voiceStatus: 'speaking' });
    dispatcher.enqueue(makeCoachingEvent({ type: 'shallow_depth', sessionId: 'session-1' }));
    expect(dispatcher.getQueueSize()).toBe(1);

    dispatcher.syncLifecycle({ workoutStatus: 'completed', voiceStatus: 'listening' });
    expect(dispatcher.getQueueSize()).toBe(0);
    expect(sentCues).toHaveLength(0);

    // New session starts: old session-1 event must be rejected
    dispatcher.syncLifecycle({ sessionId: 'session-2', workoutStatus: 'active' });
    expect(
      dispatcher.enqueue(makeCoachingEvent({ type: 'positive_reinforcement', sessionId: 'session-1' })),
    ).toBe(false);
    expect(
      dispatcher.enqueue(makeCoachingEvent({ type: 'positive_reinforcement', sessionId: 'session-2', category: 'reinforcement', severity: 'info', priority: 5 })),
    ).toBe(true);
    expect(sentCues).toHaveLength(1);
    expect(sentCues[0].sessionId).toBe('session-2');
  });

  it('10. does not send events when Gemini Live session is disconnected', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();
    dispatcher.syncLifecycle({ voiceStatus: 'disconnected' });

    expect(dispatcher.enqueue(makeCoachingEvent({ type: 'shallow_depth' }))).toBe(false);
    expect(dispatcher.getQueueSize()).toBe(0);
    expect(sentCues).toHaveLength(0);
  });

  it('11. does not queue or replay stale events across voice reconnection', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();
    dispatcher.syncLifecycle({ voiceStatus: 'speaking' });
    dispatcher.enqueue(makeCoachingEvent({ type: 'shallow_depth' }));
    expect(dispatcher.getQueueSize()).toBe(1);

    // Reconnecting clears queue and rejects new cues while disconnected/reconnecting
    dispatcher.syncLifecycle({ voiceStatus: 'reconnecting' });
    expect(dispatcher.getQueueSize()).toBe(0);
    expect(dispatcher.enqueue(makeCoachingEvent({ type: 'knee_alignment' }))).toBe(false);

    dispatcher.syncLifecycle({ voiceStatus: 'listening' });
    expect(sentCues).toHaveLength(0);
  });

  it('12. handles bounded queue overflow by keeping higher-priority cues and dropping lowest priority', () => {
    const { dispatcher } = createDispatcherHarness({ maxQueueSize: 2, minSpeechGapMs: 0 });
    dispatcher.syncLifecycle({ voiceStatus: 'speaking' });

    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'workout_milestone',
        category: 'milestone',
        severity: 'info',
        priority: 6,
      }),
    );
    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'positive_reinforcement',
        category: 'reinforcement',
        severity: 'info',
        priority: 5,
      }),
    );
    // Overflow with higher-priority correction
    dispatcher.enqueue(
      makeCoachingEvent({
        type: 'shallow_depth',
        category: 'form_correction',
        severity: 'warning',
        priority: 2,
      }),
    );

    expect(dispatcher.getQueueSize()).toBe(2);
    expect(dispatcher.getQueuedTypes()).toEqual(['shallow_depth', 'positive_reinforcement']);
  });

  it('13. rejects empty or malformed coaching events safely', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();

    expect(dispatcher.enqueue(makeCoachingEvent({ message: '   ' }))).toBe(false);
    expect(dispatcher.enqueue(makeCoachingEvent({ id: '' }))).toBe(false);
    expect(dispatcher.enqueue(makeCoachingEvent({ sessionId: '' }))).toBe(false);
    expect(
      dispatcher.enqueue({
        ...makeCoachingEvent(),
        type: 'invalid_type' as CoachingEventType,
        category: 'invalid_cat' as CoachingCategory,
        severity: 'invalid_sev' as CoachingSeverity,
      }),
    ).toBe(false);
    expect(sentCues).toHaveLength(0);
  });

  it('14. handles send failure without crashing and exposes delivery failure diagnostics cleanly', async () => {
    // Part A: Dispatcher sendCue returns false without throwing
    const { dispatcher, diagnostics } = createDispatcherHarness({ sendResult: false });
    expect(() => dispatcher.enqueue(makeCoachingEvent({ type: 'shallow_depth' }))).not.toThrow();
    expect(diagnostics.some((d) => d.level === 'warn')).toBe(true);

    // Part B: VoiceSessionManager sendCoachingCue returns false safely when disconnected
    const socket = new MockWebSocket();
    const audioIO = new MockAudioIO();
    const manager = new VoiceSessionManager(
      {
        onStateChange: () => {},
        onErrorChange: () => {},
        onTranscriptUpdate: () => {},
      },
      {
        wsUrl: 'ws://localhost:5173/api/voice/ws',
        createWebSocket: () => socket,
        createAudioIO: () => audioIO,
      },
    );
    const cue: ClientCoachingCue = {
      cueId: 'cue-1',
      eventType: 'shallow_depth',
      category: 'form_correction',
      severity: 'warning',
      priority: 2,
      message: 'Try deeper.',
      measuredValue: 112,
      confidence: 0.9,
      repNumber: 2,
      sessionId: 'session-1',
    };
    expect(manager.sendCoachingCue(cue)).toBe(false);

    // Connect manager and verify sendCoachingCue sends structured message
    const connectPromise = manager.connect();
    await vi.waitFor(() => expect(socket.onopen).not.toBeNull());
    socket.emitOpen();
    socket.emitServerMessage({ type: 'status', state: 'connected' });
    await connectPromise;

    expect(manager.sendCoachingCue(cue)).toBe(true);
    expect(socket.sent.some((m) => m.type === 'coaching_cue' && m.cue.cueId === 'cue-1')).toBe(true);

    // Part C: Backend WebSocket server forwards valid coaching_cue to Gemini and survives sendClientContent failure
    const sentClientContent: unknown[] = [];
    let shouldThrowOnSend = false;
    const fakeSession: LiveSessionLike = {
      sendRealtimeInput: () => {},
      sendClientContent: (params) => {
        if (shouldThrowOnSend) {
          throw new Error('upstream live write error');
        }
        sentClientContent.push(params);
      },
      sendToolResponse: () => {},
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
      connectLive: async () => fakeSession,
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${VOICE_WS_PATH}`, {
        origin: 'http://localhost:5173',
      });
      const serverMessages: Array<Record<string, unknown>> = [];

      await new Promise<void>((resolve) => {
        ws.on('message', (raw) => {
          const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
          serverMessages.push(parsed);
          if (parsed.type === 'status' && parsed.state === 'connected') {
            resolve();
          }
        });
      });

      ws.send(JSON.stringify({ type: 'coaching_cue', cue }));
      await vi.waitFor(() => expect(sentClientContent).toHaveLength(1));

      shouldThrowOnSend = true;
      ws.send(JSON.stringify({ type: 'coaching_cue', cue: { ...cue, cueId: 'cue-2' } }));
      await vi.waitFor(() =>
        expect(serverMessages.some((m) => m.code === 'coaching_delivery_failed')).toBe(true),
      );
      ws.close();
    } finally {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('15. disabling spoken coaching while a cue is queued drops pending stale delivery', () => {
    const { dispatcher, sentCues } = createDispatcherHarness();
    dispatcher.syncLifecycle({ voiceStatus: 'speaking' });
    dispatcher.enqueue(makeCoachingEvent({ type: 'shallow_depth' }));
    expect(dispatcher.getQueueSize()).toBe(1);

    // User toggles spoken coaching off while Gemini is speaking
    dispatcher.syncLifecycle({ spokenCoachingEnabled: false });
    expect(dispatcher.getQueueSize()).toBe(0);

    // Gemini finishes speaking and user re-enables spoken coaching: old event must not deliver
    dispatcher.syncLifecycle({ voiceStatus: 'listening', spokenCoachingEnabled: true });
    expect(sentCues).toHaveLength(0);
  });

  it('16. keeps tool confirmation gates, spoken preference persistence, and server protocol intact', () => {
    // Confirmation gate unaffected
    const gate = new ConfirmationGate(30_000);
    const pending1 = gate.createPending('end_workout', { user_confirmed: true }, 1_000);
    expect(pending1.confirmed).toBe(false);
    expect(gate.evaluateUserTranscript('maybe later', false, 1_200)).toBe('ignored_unrelated');
    expect(gate.evaluateUserTranscript('maybe later', true, 1_500)).toBe('cancelled');
    expect(gate.getPending(1_600)).toBeNull();

    const pending2 = gate.createPending('end_workout', { user_confirmed: false }, 2_000);
    expect(pending2.confirmed).toBe(false);
    expect(gate.evaluateUserTranscript('yes please', true, 2_500)).toBe('confirmed');
    expect(gate.authorizeExecution('end_workout', { user_confirmed: false }, 2_550).ok).toBe(false);
    expect(gate.authorizeExecution('end_workout', { user_confirmed: true }, 2_600)).toEqual({
      ok: true,
    });

    // Spoken preference persistence helper works when localStorage is unavailable or mocked
    const storageMap = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storageMap.set(k, v);
        },
      },
    });
    try {
      expect(loadSpokenCoachingPreference()).toBe(true);
      saveSpokenCoachingPreference(false);
      expect(loadSpokenCoachingPreference()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }

    // Server protocol validates coaching_cue and builds concise prompt
    const rawMsg = JSON.stringify({
      type: 'coaching_cue',
      cue: {
        cueId: 'cue-proto-1',
        eventType: 'shallow_depth',
        category: 'form_correction',
        severity: 'warning',
        priority: 2,
        message: 'Try lowering slightly deeper.',
        measuredValue: 112,
        confidence: 0.9,
        repNumber: 3,
        sessionId: 'session-1',
      },
    });
    const parsed = parseClientVoiceMessage(rawMsg);
    expect(parsed?.type).toBe('coaching_cue');
    if (parsed?.type === 'coaching_cue') {
      const prompt = formatCoachingCuePrompt(parsed.cue);
      expect(prompt).toContain('[COACHING CUE]');
      expect(prompt).toContain('shallow_depth');
      expect(prompt).toContain('Try lowering slightly deeper.');
    }
    expect(FORMOS_SYSTEM_INSTRUCTION).toContain('[COACHING CUE]');
  });
});
