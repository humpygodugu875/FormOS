import {
  COACHING_EVENT_TYPES,
  type CoachingDecisionEvent,
  type CoachingEventType,
  type CoachingSeverity,
} from '../../engines/coachingTypes';
import type { WorkoutStatus } from '../../types/contracts';
import type { ClientCoachingCue, VoiceConnectionState } from './voiceTypes';

export interface VoiceCoachingLifecycleState {
  sessionId: string | null;
  workoutStatus: WorkoutStatus;
  spokenCoachingEnabled: boolean;
  voiceStatus: VoiceConnectionState;
}

export interface VoiceCoachingDispatcherOptions {
  maxQueueSize?: number;
  minSpeechGapMs?: number;
  cooldownsMs?: Partial<Record<CoachingEventType, number>>;
  sendCue: (cue: ClientCoachingCue) => boolean;
  interruptPlayback?: () => void;
  onDelivered?: (event: CoachingDecisionEvent) => void;
  onDiagnostic?: (level: 'info' | 'warn' | 'error', message: string) => void;
  now?: () => number;
}

const DEFAULT_DELIVERY_COOLDOWNS_MS: Record<CoachingEventType, number> = {
  unstable_tracking: 6000,
  excessive_torso_lean: 8000,
  knee_alignment: 8000,
  movement_asymmetry: 8000,
  shallow_depth: 10_000,
  incomplete_repetition: 6000,
  inconsistent_tempo: 12_000,
  positive_reinforcement: 12_000,
  workout_milestone: 0,
  recovery_suggestion: 15_000,
};

const SEVERITY_RANK: Record<CoachingSeverity, number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

function getEffectiveRank(event: CoachingDecisionEvent): number {
  if (event.severity === 'critical' || event.priority <= 1) {
    return 1;
  }
  return Math.max(1, Math.min(6, event.priority));
}

function isValidCoachingEvent(event: unknown): event is CoachingDecisionEvent {
  if (!event || typeof event !== 'object') {
    return false;
  }
  const e = event as Partial<CoachingDecisionEvent>;
  if (
    typeof e.id !== 'string' ||
    !e.id.trim() ||
    typeof e.sessionId !== 'string' ||
    !e.sessionId.trim() ||
    typeof e.message !== 'string' ||
    !e.message.trim() ||
    typeof e.priority !== 'number' ||
    !Number.isInteger(e.priority) ||
    e.priority < 1 ||
    e.priority > 6
  ) {
    return false;
  }

  if (!COACHING_EVENT_TYPES.includes(e.type as CoachingEventType)) {
    return false;
  }

  if (e.severity !== 'info' && e.severity !== 'warning' && e.severity !== 'critical') {
    return false;
  }

  return true;
}

function makeDedupKey(event: CoachingDecisionEvent): string {
  return `${event.sessionId}:${event.type}:${event.repNumber ?? 'live'}:${String(event.measuredValue ?? 'null')}`;
}

/**
 * Coordinates delivery of Phase 3C.1 CoachingDecisionEvents to the active Gemini Live
 * voice session with bounded priority queuing, cooldowns, deduplication, and lifecycle safety.
 */
export class VoiceCoachingDispatcher {
  private readonly maxQueueSize: number;
  private readonly minSpeechGapMs: number;
  private readonly cooldownsMs: Record<CoachingEventType, number>;
  private readonly sendCue: (cue: ClientCoachingCue) => boolean;
  private readonly interruptPlayback?: () => void;
  private readonly onDelivered?: (event: CoachingDecisionEvent) => void;
  private readonly onDiagnostic?: (level: 'info' | 'warn' | 'error', message: string) => void;
  private readonly now: () => number;

  private lifecycle: VoiceCoachingLifecycleState = {
    sessionId: null,
    workoutStatus: 'idle',
    spokenCoachingEnabled: true,
    voiceStatus: 'disconnected',
  };

  private queue: CoachingDecisionEvent[] = [];
  private seenCueIds = new Set<string>();
  private seenDedupKeys = new Set<string>();
  private lastDeliveredAtByType = new Map<CoachingEventType, number>();
  private lastDeliveredSeverityByType = new Map<CoachingEventType, CoachingSeverity>();
  private lastDeliveredAtAnyMs = -Infinity;
  private currentlySpeakingRank: number | null = null;

  constructor(options: VoiceCoachingDispatcherOptions) {
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? 6);
    this.minSpeechGapMs = Math.max(0, options.minSpeechGapMs ?? 2000);
    this.cooldownsMs = { ...DEFAULT_DELIVERY_COOLDOWNS_MS, ...options.cooldownsMs };
    this.sendCue = options.sendCue;
    this.interruptPlayback = options.interruptPlayback;
    this.onDelivered = options.onDelivered;
    this.onDiagnostic = options.onDiagnostic;
    this.now = options.now ?? (() => Date.now());
  }

  getQueueSize(): number {
    return this.queue.length;
  }

  getQueuedTypes(): CoachingEventType[] {
    return this.queue.map((e) => e.type);
  }

  clearQueue(): void {
    this.queue = [];
  }

  private resetSessionTracking(): void {
    this.queue = [];
    this.seenCueIds.clear();
    this.seenDedupKeys.clear();
    this.lastDeliveredAtByType.clear();
    this.lastDeliveredSeverityByType.clear();
    this.lastDeliveredAtAnyMs = -Infinity;
    this.currentlySpeakingRank = null;
  }

  private isDeliveryAllowed(): boolean {
    const { sessionId, workoutStatus, spokenCoachingEnabled, voiceStatus } = this.lifecycle;
    const voiceConnected =
      voiceStatus === 'connected' ||
      voiceStatus === 'listening' ||
      voiceStatus === 'speaking';
    return (
      spokenCoachingEnabled &&
      workoutStatus === 'active' &&
      sessionId !== null &&
      voiceConnected
    );
  }

  syncLifecycle(next: Partial<VoiceCoachingLifecycleState>): void {
    const prev = this.lifecycle;
    const merged: VoiceCoachingLifecycleState = { ...prev, ...next };
    this.lifecycle = merged;

    // Session changed -> purge everything from previous session.
    if (merged.sessionId !== prev.sessionId) {
      this.resetSessionTracking();
      return;
    }

    // Pause, end, disable, disconnect, reconnect, or error -> drop stale queued cues immediately.
    const voiceDisconnectedOrBusy =
      merged.voiceStatus === 'disconnected' ||
      merged.voiceStatus === 'reconnecting' ||
      merged.voiceStatus === 'error' ||
      merged.voiceStatus === 'requesting_permission' ||
      merged.voiceStatus === 'connecting';

    if (
      !merged.spokenCoachingEnabled ||
      merged.workoutStatus !== 'active' ||
      merged.sessionId === null ||
      voiceDisconnectedOrBusy
    ) {
      this.clearQueue();
      this.currentlySpeakingRank = null;
      return;
    }

    if (merged.voiceStatus === 'listening' || merged.voiceStatus === 'connected') {
      this.currentlySpeakingRank = null;
      this.flush();
    }
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => {
      const rankDiff = getEffectiveRank(a) - getEffectiveRank(b);
      if (rankDiff !== 0) return rankDiff;
      const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (sevDiff !== 0) return sevDiff;
      return a.timestampMs - b.timestampMs;
    });
  }

  private canDeliverNow(event: CoachingDecisionEvent, nowMs: number): boolean {
    const isCritical = getEffectiveRank(event) === 1;
    const lastTypeAt = this.lastDeliveredAtByType.get(event.type);
    const typeCooldown = this.cooldownsMs[event.type];

    if (lastTypeAt !== undefined && nowMs - lastTypeAt < typeCooldown) {
      const prevSev = this.lastDeliveredSeverityByType.get(event.type) ?? 'info';
      if (SEVERITY_RANK[event.severity] <= SEVERITY_RANK[prevSev]) {
        return false;
      }
    }

    if (!isCritical && nowMs - this.lastDeliveredAtAnyMs < this.minSpeechGapMs) {
      return false;
    }

    return true;
  }

  enqueue(rawEvent: CoachingDecisionEvent): boolean {
    if (!isValidCoachingEvent(rawEvent)) {
      this.onDiagnostic?.('warn', 'Rejected malformed or empty coaching event.');
      return false;
    }

    if (!this.isDeliveryAllowed()) {
      return false;
    }

    if (rawEvent.sessionId !== this.lifecycle.sessionId) {
      return false;
    }

    const dedupKey = makeDedupKey(rawEvent);
    if (this.seenCueIds.has(rawEvent.id) || this.seenDedupKeys.has(dedupKey)) {
      return false;
    }

    const nowMs = this.now();
    if (!this.canDeliverNow(rawEvent, nowMs)) {
      return false;
    }

    if (this.queue.length >= this.maxQueueSize) {
      this.sortQueue();
      const lowest = this.queue[this.queue.length - 1];
      if (getEffectiveRank(rawEvent) < getEffectiveRank(lowest)) {
        this.queue.pop();
      } else {
        return false;
      }
    }

    this.seenCueIds.add(rawEvent.id);
    this.seenDedupKeys.add(dedupKey);
    this.queue.push(rawEvent);
    this.sortQueue();

    return this.flush();
  }

  flush(): boolean {
    if (!this.isDeliveryAllowed() || this.queue.length === 0) {
      return false;
    }

    const head = this.queue[0];
    const headRank = getEffectiveRank(head);

    if (this.lifecycle.voiceStatus === 'speaking') {
      const canInterrupt =
        headRank === 1 &&
        this.currentlySpeakingRank !== null &&
        this.currentlySpeakingRank > 1;
      if (!canInterrupt) {
        return false;
      }
      this.interruptPlayback?.();
    }

    const nowMs = this.now();
    if (!this.canDeliverNow(head, nowMs)) {
      // Drop stale queued item if cooldown prevents delivery right now so it doesn't stall queue.
      this.queue.shift();
      return false;
    }

    this.queue.shift();

    const cue: ClientCoachingCue = {
      cueId: head.id,
      eventType: head.type,
      category: head.category,
      severity: head.severity,
      priority: head.priority,
      message: head.message,
      measuredValue: head.measuredValue,
      confidence: head.confidence,
      repNumber: head.repNumber,
      sessionId: head.sessionId,
      interrupt: this.lifecycle.voiceStatus === 'speaking' && headRank === 1,
    };

    try {
      const ok = this.sendCue(cue);
      if (!ok) {
        this.onDiagnostic?.('warn', `Failed to send coaching cue "${head.type}" to Gemini session.`);
        return false;
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown send error';
      this.onDiagnostic?.('warn', `Voice coaching delivery error: ${detail}`);
      return false;
    }

    this.lastDeliveredAtByType.set(head.type, nowMs);
    this.lastDeliveredSeverityByType.set(head.type, head.severity);
    this.lastDeliveredAtAnyMs = nowMs;
    this.currentlySpeakingRank = headRank;
    this.onDelivered?.(head);
    return true;
  }
}
