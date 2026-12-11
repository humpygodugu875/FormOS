import { create } from 'zustand';
import type { DiagnosticEvent, WorkoutState } from '../types/contracts';
import type { CameraStatus } from '../features/camera/cameraLifecycle';
import type {
  PoseDelegate,
  PoseModelStatus,
  PoseTelemetrySnapshot,
} from '../features/pose/poseMetrics';
import type { SquatLiveSnapshot } from '../engines/squatTypes';
import type {
  CoachingDecisionEvent,
  CoachingSessionStats,
} from '../engines/coachingTypes';
import type { WorkoutContext } from '../features/agent/workoutContext';
import {
  WorkoutRecommendationSchema,
  type WorkoutRecommendation,
} from '../../server/recommendationTypes';
import {
  loadTargetRepsPreference,
  saveTargetRepsPreference,
} from '../services/recommendationStorage';
import type {
  VoiceConnectionState,
  VoiceErrorInfo,
  VoiceTranscriptEntry,
} from '../features/voice/voiceTypes';

export type AgentActivityState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'requesting_action'
  | 'confirming_action'
  | 'executing_action'
  | 'action_completed'
  | 'action_failed';

export interface PendingConfirmationSummary {
  id: string;
  toolName: string;
  summary: string;
  expiresAtMs: number;
}

export interface AgentToolLogEntry {
  id: string;
  toolName: string;
  success: boolean;
  message: string;
  code?: string;
  timestampIso: string;
}

export interface ServerHealthStatus {
  status: 'unknown' | 'ok' | 'unreachable';
  geminiConfigured: boolean;
  checkedAtIso: string | null;
  error?: string;
}

export interface PoseEngineState {
  modelStatus: PoseModelStatus;
  delegate: PoseDelegate | null;
  error?: string;
}

export const initialSquatSnapshot: SquatLiveSnapshot = {
  state: 'idle',
  landmarkSpace: null,
  validReps: 0,
  incompleteReps: 0,
  totalAttempts: 0,
  leftKneeAngleDeg: null,
  rightKneeAngleDeg: null,
  smoothedKneeAngleDeg: null,
  leftHipAngleDeg: null,
  rightHipAngleDeg: null,
  torsoInclinationDeg: null,
  hipDisplacementImage: null,
  currentDepth: null,
  currentRepElapsedMs: 0,
  latestTempo: null,
  completedReps: [],
  liveFeedback: [],
  feedbackHistory: [],
  trackingPaused: false,
};

interface AppStoreState {
  phase: string;
  workout: WorkoutState;
  serverHealth: ServerHealthStatus;
  cameraStatus: CameraStatus;
  poseEngine: PoseEngineState;
  poseTelemetry: PoseTelemetrySnapshot;
  squatSnapshot: SquatLiveSnapshot;
  workoutSessionId: string | null;
  squatSessionStartedAtMs: number | null;
  squatSessionEndedAtMs: number | null;
  squatSessionEpoch: number;
  pausedAtMs: number | null;
  pausedAccumulatedMs: number;
  pauseReason: string | null;
  currentSessionNotes: string[];
  lastSavedSessionId: string | null;
  voiceStatus: VoiceConnectionState;
  voiceError: VoiceErrorInfo | null;
  voiceTranscript: VoiceTranscriptEntry[];
  agentActivity: AgentActivityState;
  pendingConfirmation: PendingConfirmationSummary | null;
  toolLogs: AgentToolLogEntry[];
  coachingEnabled: boolean;
  spokenCoachingEnabled: boolean;
  coachingLatestEvent: CoachingDecisionEvent | null;
  lastSpokenCoachingEvent: CoachingDecisionEvent | null;
  coachingHistory: CoachingDecisionEvent[];
  coachingPriority: number | null;
  coachingStats: CoachingSessionStats;
  lastPublishedWorkoutContext: WorkoutContext | null;
  lastContextPublishedAtIso: string | null;
  recommendationRevision: number;
  diagnostics: DiagnosticEvent[];
  setServerHealth: (health: ServerHealthStatus) => void;
  setCameraStatus: (status: CameraStatus) => void;
  setPoseEngine: (engine: PoseEngineState) => void;
  setPoseTelemetry: (telemetry: PoseTelemetrySnapshot) => void;
  setSquatSnapshot: (snapshot: SquatLiveSnapshot) => void;
  startSquatSessionIfIdle: (nowMs: number) => void;
  startWorkoutSession: (nowMs: number) => string;
  pauseWorkoutSession: (nowMs: number, reason?: string) => boolean;
  resumeWorkoutSession: (nowMs: number) => boolean;
  endSquatSession: (nowMs: number) => void;
  resetSquatSession: (nowMs: number) => void;
  attachCurrentSessionNote: (note: string) => void;
  markSessionSaved: (sessionId: string) => void;
  applyApprovedWorkoutTarget: (
    recommendation: WorkoutRecommendation,
    maxSafeTarget?: number,
  ) => boolean;
  bumpRecommendationRevision: () => void;
  setVoiceStatus: (status: VoiceConnectionState) => void;
  setVoiceError: (error: VoiceErrorInfo | null) => void;
  setVoiceTranscript: (entries: VoiceTranscriptEntry[]) => void;
  setAgentActivity: (activity: AgentActivityState) => void;
  setPendingConfirmation: (pending: PendingConfirmationSummary | null) => void;
  addToolLog: (entry: Omit<AgentToolLogEntry, 'id' | 'timestampIso'>) => void;
  setCoachingEnabled: (enabled: boolean) => void;
  setSpokenCoachingEnabled: (enabled: boolean) => void;
  recordCoachingEvent: (event: CoachingDecisionEvent, stats: CoachingSessionStats) => void;
  setLastSpokenCoachingEvent: (event: CoachingDecisionEvent | null) => void;
  resetCoachingState: () => void;
  setLastPublishedWorkoutContext: (context: WorkoutContext | null) => void;
  addDiagnostic: (event: Omit<DiagnosticEvent, 'id' | 'timestampIso'>) => void;
}

const initialWorkoutState: WorkoutState = {
  status: 'idle',
  exerciseId: 'bodyweight_squat',
  currentSet: 1,
  targetReps: loadTargetRepsPreference(),
  completedReps: 0,
  restRemainingSeconds: 0,
  startedAtIso: null,
  elapsedSeconds: 0,
};

const initialPoseTelemetry: PoseTelemetrySnapshot = {
  detectedPeople: 0,
  averageVisibility: null,
  fps: 0,
  inferenceMs: 0,
  trackingStatus: 'idle',
};

const SPOKEN_COACHING_STORAGE_KEY = 'formos.spoken_coaching_enabled.v1';

export function loadSpokenCoachingPreference(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) {
    return true;
  }
  try {
    const raw = window.localStorage.getItem(SPOKEN_COACHING_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveSpokenCoachingPreference(enabled: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(SPOKEN_COACHING_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage write errors for UI preference.
  }
}

const initialCoachingStats: CoachingSessionStats = {
  totalEvents: 0,
  correctionsCount: 0,
  reinforcementsCount: 0,
  milestonesCount: 0,
  improvementsDetected: 0,
  deteriorationsDetected: 0,
};

export const useAppStore = create<AppStoreState>((set) => ({
  phase: 'Phase 3C.2 — Real-Time Voice Coaching',
  workout: initialWorkoutState,
  serverHealth: {
    status: 'unknown',
    geminiConfigured: false,
    checkedAtIso: null,
  },
  cameraStatus: 'idle',
  poseEngine: {
    modelStatus: 'uninitialized',
    delegate: null,
  },
  poseTelemetry: initialPoseTelemetry,
  squatSnapshot: initialSquatSnapshot,
  workoutSessionId: null,
  squatSessionStartedAtMs: null,
  squatSessionEndedAtMs: null,
  squatSessionEpoch: 0,
  pausedAtMs: null,
  pausedAccumulatedMs: 0,
  pauseReason: null,
  currentSessionNotes: [],
  lastSavedSessionId: null,
  voiceStatus: 'disconnected',
  voiceError: null,
  voiceTranscript: [],
  agentActivity: 'idle',
  pendingConfirmation: null,
  toolLogs: [],
  coachingEnabled: true,
  spokenCoachingEnabled: loadSpokenCoachingPreference(),
  coachingLatestEvent: null,
  lastSpokenCoachingEvent: null,
  coachingHistory: [],
  coachingPriority: null,
  coachingStats: initialCoachingStats,
  lastPublishedWorkoutContext: null,
  lastContextPublishedAtIso: null,
  recommendationRevision: 0,
  diagnostics: [
    {
      id: 'init-3c2',
      timestampIso: new Date().toISOString(),
      subsystem: 'environment',
      level: 'info',
      message: 'Phase 3C.2 real-time voice coaching store initialized.',
    },
  ],
  setServerHealth: (serverHealth) => set({ serverHealth }),
  setCameraStatus: (cameraStatus) => set({ cameraStatus }),
  setPoseEngine: (poseEngine) => set({ poseEngine }),
  setPoseTelemetry: (poseTelemetry) => set({ poseTelemetry }),
  setSquatSnapshot: (squatSnapshot) =>
    set((state) => ({
      squatSnapshot,
      workout: {
        ...state.workout,
        completedReps: squatSnapshot.validReps,
      },
    })),
  startSquatSessionIfIdle: (nowMs) =>
    set((state) => {
      if (state.squatSessionStartedAtMs !== null && state.squatSessionEndedAtMs === null) {
        return state;
      }
      if (state.squatSessionEndedAtMs !== null) {
        return state;
      }
      const sessionId = `session-${nowMs}-${state.squatSessionEpoch}`;
      return {
        workoutSessionId: sessionId,
        squatSessionStartedAtMs: nowMs,
        squatSessionEndedAtMs: null,
        pausedAtMs: null,
        pausedAccumulatedMs: 0,
        pauseReason: null,
        currentSessionNotes: [],
        workout: {
          ...state.workout,
          status: 'active',
          startedAtIso: new Date(nowMs).toISOString(),
        },
      };
    }),
  startWorkoutSession: (nowMs) => {
    let createdId = '';
    set((state) => {
      const nextEpoch = state.squatSessionEpoch + 1;
      createdId = `session-${nowMs}-${nextEpoch}`;
      return {
        squatSnapshot: initialSquatSnapshot,
        workoutSessionId: createdId,
        squatSessionStartedAtMs: nowMs,
        squatSessionEndedAtMs: null,
        squatSessionEpoch: nextEpoch,
        pausedAtMs: null,
        pausedAccumulatedMs: 0,
        pauseReason: null,
        currentSessionNotes: [],
        lastSavedSessionId: null,
        coachingLatestEvent: null,
        lastSpokenCoachingEvent: null,
        coachingHistory: [],
        coachingPriority: null,
        coachingStats: initialCoachingStats,
        workout: {
          ...state.workout,
          status: 'active',
          completedReps: 0,
          startedAtIso: new Date(nowMs).toISOString(),
        },
      };
    });
    return createdId;
  },
  pauseWorkoutSession: (nowMs, reason) => {
    let changed = false;
    set((state) => {
      if (state.workout.status !== 'active' || state.squatSessionStartedAtMs === null) {
        return state;
      }
      changed = true;
      return {
        pausedAtMs: nowMs,
        pauseReason: reason ?? null,
        workout: {
          ...state.workout,
          status: 'paused',
        },
      };
    });
    return changed;
  },
  resumeWorkoutSession: (nowMs) => {
    let changed = false;
    set((state) => {
      if (state.workout.status !== 'paused' || state.squatSessionStartedAtMs === null) {
        return state;
      }
      changed = true;
      const pauseDelta = state.pausedAtMs !== null ? Math.max(0, nowMs - state.pausedAtMs) : 0;
      return {
        pausedAtMs: null,
        pausedAccumulatedMs: state.pausedAccumulatedMs + pauseDelta,
        pauseReason: null,
        workout: {
          ...state.workout,
          status: 'active',
        },
      };
    });
    return changed;
  },
  endSquatSession: (nowMs) =>
    set((state) => {
      const pauseDelta =
        state.workout.status === 'paused' && state.pausedAtMs !== null
          ? Math.max(0, nowMs - state.pausedAtMs)
          : 0;
      return {
        squatSessionEndedAtMs: state.squatSessionEndedAtMs ?? nowMs,
        pausedAtMs: null,
        pausedAccumulatedMs: state.pausedAccumulatedMs + pauseDelta,
        workout: {
          ...state.workout,
          status: 'completed',
        },
      };
    }),
  resetSquatSession: (nowMs) =>
    set((state) => {
      const nextEpoch = state.squatSessionEpoch + 1;
      const nextStatus = state.cameraStatus === 'active' ? 'active' : 'idle';
      const nextId = nextStatus === 'active' ? `session-${nowMs}-${nextEpoch}` : null;
      return {
        squatSnapshot: initialSquatSnapshot,
        workoutSessionId: nextId,
        squatSessionStartedAtMs: nextStatus === 'active' ? nowMs : null,
        squatSessionEndedAtMs: null,
        squatSessionEpoch: nextEpoch,
        pausedAtMs: null,
        pausedAccumulatedMs: 0,
        pauseReason: null,
        currentSessionNotes: [],
        lastSavedSessionId: null,
        coachingLatestEvent: null,
        lastSpokenCoachingEvent: null,
        coachingHistory: [],
        coachingPriority: null,
        coachingStats: initialCoachingStats,
        workout: {
          ...state.workout,
          status: nextStatus,
          completedReps: 0,
          startedAtIso: nextStatus === 'active' ? new Date(nowMs).toISOString() : null,
        },
      };
    }),
  attachCurrentSessionNote: (note) =>
    set((state) => ({
      currentSessionNotes: [...state.currentSessionNotes, note],
    })),
  markSessionSaved: (lastSavedSessionId) => set({ lastSavedSessionId }),
  applyApprovedWorkoutTarget: (recommendation, maxSafeTarget = 50) => {
    const parsed = WorkoutRecommendationSchema.safeParse(recommendation);
    if (!parsed.success) {
      return false;
    }
    const rec = parsed.data;
    if (!rec.requiresUserApproval || rec.recommendationStatus !== 'pending_approval') {
      return false;
    }
    const ceiling = Math.max(5, Math.min(50, Math.floor(maxSafeTarget)));
    if (rec.suggestedRepTarget < 1 || rec.suggestedRepTarget > ceiling) {
      return false;
    }
    saveTargetRepsPreference(rec.suggestedRepTarget, 1, ceiling);
    set((state) => ({
      workout: {
        ...state.workout,
        targetReps: rec.suggestedRepTarget,
      },
      recommendationRevision: state.recommendationRevision + 1,
      diagnostics: [
        {
          id: `diag-${Date.now()}-${state.diagnostics.length}`,
          timestampIso: new Date().toISOString(),
          subsystem: 'tools' as const,
          level: 'info' as const,
          message: `Approved workout target update: ${rec.suggestedRepTarget} reps (${rec.recommendationCategory}).`,
        },
        ...state.diagnostics,
      ].slice(0, 50),
    }));
    return true;
  },
  bumpRecommendationRevision: () =>
    set((state) => ({
      recommendationRevision: state.recommendationRevision + 1,
    })),
  setVoiceStatus: (voiceStatus) => set({ voiceStatus }),
  setVoiceError: (voiceError) => set({ voiceError }),
  setVoiceTranscript: (voiceTranscript) => set({ voiceTranscript }),
  setAgentActivity: (agentActivity) => set({ agentActivity }),
  setPendingConfirmation: (pendingConfirmation) => set({ pendingConfirmation }),
  addToolLog: (entry) =>
    set((state) => ({
      toolLogs: [
        {
          ...entry,
          id: `tool-${Date.now()}-${state.toolLogs.length}`,
          timestampIso: new Date().toISOString(),
        },
        ...state.toolLogs,
      ].slice(0, 25),
    })),
  setCoachingEnabled: (coachingEnabled) => set({ coachingEnabled }),
  setSpokenCoachingEnabled: (spokenCoachingEnabled) => {
    saveSpokenCoachingPreference(spokenCoachingEnabled);
    set({ spokenCoachingEnabled });
  },
  recordCoachingEvent: (event, coachingStats) =>
    set((state) => ({
      coachingLatestEvent: event,
      coachingPriority: event.priority,
      coachingHistory: [event, ...state.coachingHistory].slice(0, 30),
      coachingStats,
    })),
  setLastSpokenCoachingEvent: (lastSpokenCoachingEvent) => set({ lastSpokenCoachingEvent }),
  resetCoachingState: () =>
    set({
      coachingLatestEvent: null,
      lastSpokenCoachingEvent: null,
      coachingPriority: null,
      coachingHistory: [],
      coachingStats: initialCoachingStats,
    }),
  setLastPublishedWorkoutContext: (lastPublishedWorkoutContext) =>
    set({
      lastPublishedWorkoutContext,
      lastContextPublishedAtIso: lastPublishedWorkoutContext?.updatedAtIso ?? null,
    }),
  addDiagnostic: (event) =>
    set((state) => ({
      diagnostics: [
        {
          ...event,
          id: `diag-${Date.now()}-${state.diagnostics.length}`,
          timestampIso: new Date().toISOString(),
        },
        ...state.diagnostics,
      ].slice(0, 50),
    })),
}));
