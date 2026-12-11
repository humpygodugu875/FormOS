import { computeSquatSessionSummary } from '../engines/squatAnalysis';
import type {
  FormIssueCode,
  SquatDepthClass,
  SquatLiveSnapshot,
  SquatSessionSummary,
} from '../engines/squatTypes';

export interface StoredWorkoutSession {
  id: string;
  timestampIso: string;
  workoutType: 'squat';
  validReps: number;
  incompleteReps: number;
  totalRepetitions: number;
  durationSec: number;
  averageTempoNotation: string | null;
  averageRepDurationSec: number | null;
  averageDepth: SquatDepthClass | null;
  feedbackFrequency: Record<FormIssueCode, number>;
  status: 'completed';
  notes: string[];
}

export type PersonalRecordMetric =
  | 'max_repetitions'
  | 'best_session'
  | 'best_squat_depth';

export interface PersonalRecordResult {
  metric: PersonalRecordMetric;
  hasRecord: boolean;
  value: number | string | null;
  sessionId: string | null;
  achievedAtIso: string | null;
  details: string;
}

export interface WorkoutStorageAdapter {
  loadSessions: () => StoredWorkoutSession[];
  saveSession: (session: StoredWorkoutSession) => void;
  appendSessionNote: (sessionId: string, note: string) => StoredWorkoutSession;
}

const STORAGE_KEY = 'formos.workout_sessions.v1';

const DEPTH_RANK: Record<SquatDepthClass, number> = {
  Shallow: 1,
  Moderate: 2,
  Deep: 3,
};

function isValidStoredSession(value: unknown): value is StoredWorkoutSession {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<StoredWorkoutSession>;
  return (
    typeof s.id === 'string' &&
    typeof s.timestampIso === 'string' &&
    s.workoutType === 'squat' &&
    typeof s.validReps === 'number' &&
    typeof s.incompleteReps === 'number' &&
    typeof s.totalRepetitions === 'number' &&
    typeof s.durationSec === 'number' &&
    s.status === 'completed' &&
    Array.isArray(s.notes)
  );
}

/**
 * Browser LocalStorage persistence adapter with explicit error propagation on write failure.
 */
export class LocalStorageWorkoutAdapter implements WorkoutStorageAdapter {
  private readonly key: string;

  constructor(key = STORAGE_KEY) {
    this.key = key;
  }

  loadSessions(): StoredWorkoutSession[] {
    if (typeof window === 'undefined' || !window.localStorage) {
      return [];
    }
    try {
      const raw = window.localStorage.getItem(this.key);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isValidStoredSession);
    } catch {
      return [];
    }
  }

  saveSession(session: StoredWorkoutSession): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      throw new Error('Browser localStorage is unavailable.');
    }
    const existing = this.loadSessions();
    if (existing.some((item) => item.id === session.id)) {
      return;
    }
    const updated = [session, ...existing].slice(0, 100);
    window.localStorage.setItem(this.key, JSON.stringify(updated));
  }

  appendSessionNote(sessionId: string, note: string): StoredWorkoutSession {
    if (typeof window === 'undefined' || !window.localStorage) {
      throw new Error('Browser localStorage is unavailable.');
    }
    const existing = this.loadSessions();
    const index = existing.findIndex((item) => item.id === sessionId);
    if (index === -1) {
      throw new Error(`Workout session "${sessionId}" not found in storage.`);
    }
    const target = existing[index];
    const updatedSession: StoredWorkoutSession = {
      ...target,
      notes: [...target.notes, note],
    };
    const nextList = [...existing];
    nextList[index] = updatedSession;
    window.localStorage.setItem(this.key, JSON.stringify(nextList));
    return updatedSession;
  }
}

/**
 * Deterministic in-memory storage adapter for isolated unit testing.
 */
export class InMemoryWorkoutStorageAdapter implements WorkoutStorageAdapter {
  private sessions: StoredWorkoutSession[];

  constructor(initialSessions: StoredWorkoutSession[] = []) {
    this.sessions = initialSessions.map((s) => ({ ...s, notes: [...s.notes] }));
  }

  loadSessions(): StoredWorkoutSession[] {
    return this.sessions.map((s) => ({ ...s, notes: [...s.notes] }));
  }

  saveSession(session: StoredWorkoutSession): void {
    if (this.sessions.some((item) => item.id === session.id)) {
      return;
    }
    this.sessions = [{ ...session, notes: [...session.notes] }, ...this.sessions];
  }

  appendSessionNote(sessionId: string, note: string): StoredWorkoutSession {
    const index = this.sessions.findIndex((item) => item.id === sessionId);
    if (index === -1) {
      throw new Error(`Workout session "${sessionId}" not found in storage.`);
    }
    const updated: StoredWorkoutSession = {
      ...this.sessions[index],
      notes: [...this.sessions[index].notes, note],
    };
    this.sessions[index] = updated;
    return { ...updated, notes: [...updated.notes] };
  }
}

/**
 * Deterministically computes a personal record from actual stored workout sessions.
 */
export function computePersonalRecord(
  sessions: StoredWorkoutSession[],
  metric: PersonalRecordMetric,
): PersonalRecordResult {
  const completed = sessions.filter((s) => s.status === 'completed');
  if (completed.length === 0) {
    return {
      metric,
      hasRecord: false,
      value: null,
      sessionId: null,
      achievedAtIso: null,
      details: 'No completed workout sessions have been saved yet.',
    };
  }

  switch (metric) {
    case 'max_repetitions': {
      const withReps = completed.filter((s) => s.validReps > 0);
      if (withReps.length === 0) {
        return {
          metric,
          hasRecord: false,
          value: null,
          sessionId: null,
          achievedAtIso: null,
          details: 'No sessions with valid repetitions recorded yet.',
        };
      }
      const best = withReps.reduce((acc, cur) =>
        cur.validReps > acc.validReps ? cur : acc,
      );
      return {
        metric,
        hasRecord: true,
        value: best.validReps,
        sessionId: best.id,
        achievedAtIso: best.timestampIso,
        details: `Maximum ${best.validReps} valid repetitions in a session.`,
      };
    }

    case 'best_session': {
      const withReps = completed.filter((s) => s.validReps > 0);
      if (withReps.length === 0) {
        return {
          metric,
          hasRecord: false,
          value: null,
          sessionId: null,
          achievedAtIso: null,
          details: 'No completed sessions with valid repetitions recorded yet.',
        };
      }
      const best = withReps.reduce((acc, cur) => {
        if (cur.validReps !== acc.validReps) {
          return cur.validReps > acc.validReps ? cur : acc;
        }
        const curRank = cur.averageDepth ? DEPTH_RANK[cur.averageDepth] : 0;
        const accRank = acc.averageDepth ? DEPTH_RANK[acc.averageDepth] : 0;
        if (curRank !== accRank) {
          return curRank > accRank ? cur : acc;
        }
        return cur.durationSec > acc.durationSec ? cur : acc;
      });
      return {
        metric,
        hasRecord: true,
        value: `${best.validReps} reps (${best.averageDepth ?? 'n/a'} depth, ${best.durationSec}s)`,
        sessionId: best.id,
        achievedAtIso: best.timestampIso,
        details: `Best session: ${best.validReps} valid reps in ${best.durationSec}s.`,
      };
    }

    case 'best_squat_depth': {
      const withDepth = completed.filter(
        (s): s is StoredWorkoutSession & { averageDepth: SquatDepthClass } =>
          s.averageDepth !== null && s.validReps > 0,
      );
      if (withDepth.length === 0) {
        return {
          metric,
          hasRecord: false,
          value: null,
          sessionId: null,
          achievedAtIso: null,
          details: 'No comparable squat depth records saved yet.',
        };
      }
      const best = withDepth.reduce((acc, cur) => {
        const curRank = DEPTH_RANK[cur.averageDepth];
        const accRank = DEPTH_RANK[acc.averageDepth];
        if (curRank !== accRank) {
          return curRank > accRank ? cur : acc;
        }
        return cur.validReps > acc.validReps ? cur : acc;
      });
      return {
        metric,
        hasRecord: true,
        value: best.averageDepth,
        sessionId: best.id,
        achievedAtIso: best.timestampIso,
        details: `Deepest session average depth: ${best.averageDepth} (${best.validReps} valid reps).`,
      };
    }
  }
}

export const defaultWorkoutStorage = new LocalStorageWorkoutAdapter();

export interface CompletedSessionPersistInput {
  sessionId: string | null;
  squatSnapshot: SquatLiveSnapshot;
  activeDurationMs: number;
  notes: string[];
  lastSavedSessionId: string | null;
  nowMs: number;
}

export type PersistCompletedSessionResult =
  | {
      ok: true;
      session: StoredWorkoutSession;
      summary: SquatSessionSummary;
      alreadySaved: boolean;
    }
  | {
      ok: false;
      code: 'NO_SESSION' | 'PERSISTENCE_FAILED';
      message: string;
      session: StoredWorkoutSession | null;
      summary: SquatSessionSummary;
    };

/**
 * Shared idempotent persistence helper reused by both ActionExecutor (end_workout tool)
 * and manual SquatLabPanel End & Summarize clicks. Preserves session ID, notes, and metrics,
 * avoids duplicate saves, and reports storage failures honestly without altering active state.
 */
export function persistCompletedSquatSession(
  storage: WorkoutStorageAdapter,
  input: CompletedSessionPersistInput,
  markSaved: (sessionId: string) => void,
): PersistCompletedSessionResult {
  const summary = computeSquatSessionSummary(input.squatSnapshot, input.activeDurationMs);

  if (!input.sessionId) {
    return {
      ok: false,
      code: 'NO_SESSION',
      message: 'No active or completed workout session ID is available to save.',
      session: null,
      summary,
    };
  }

  const sessionRecord: StoredWorkoutSession = {
    id: input.sessionId,
    timestampIso: new Date(input.nowMs).toISOString(),
    workoutType: 'squat',
    validReps: summary.validRepetitions,
    incompleteReps: summary.incompleteRepetitions,
    totalRepetitions: summary.totalRepetitions,
    durationSec: summary.sessionDurationSec,
    averageTempoNotation: summary.averageTempoNotation,
    averageRepDurationSec: summary.averageRepDurationSec,
    averageDepth: summary.averageDepth,
    feedbackFrequency: summary.feedbackFrequency,
    status: 'completed',
    notes: [...input.notes],
  };

  if (input.lastSavedSessionId === input.sessionId) {
    return {
      ok: true,
      session: sessionRecord,
      summary,
      alreadySaved: true,
    };
  }

  try {
    const existing = storage.loadSessions().find((item) => item.id === input.sessionId);
    if (existing) {
      markSaved(input.sessionId);
      return {
        ok: true,
        session: existing,
        summary,
        alreadySaved: true,
      };
    }

    storage.saveSession(sessionRecord);
    markSaved(input.sessionId);
    return {
      ok: true,
      session: sessionRecord,
      summary,
      alreadySaved: false,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Storage write error';
    return {
      ok: false,
      code: 'PERSISTENCE_FAILED',
      message: `The workout ended (${summary.validRepetitions} valid reps), but saving to storage failed: ${reason}`,
      session: sessionRecord,
      summary,
    };
  }
}
