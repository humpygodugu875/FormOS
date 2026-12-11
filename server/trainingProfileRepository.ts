import {
  MAX_ANALYSIS_SESSIONS,
  StoredSessionInputSchema,
  type ProfileDepthClass,
  type ProfileFormIssueCode,
} from './trainingProfileTypes.js';

export interface NormalizedWorkoutSession {
  id: string;
  timestampIso: string;
  timestampMs: number;
  workoutType: 'squat';
  validReps: number;
  incompleteReps: number;
  totalRepetitions: number;
  /** Positive measured duration in seconds; null when duration was unrecorded or 0. */
  durationSec: number | null;
  averageTempoNotation: string | null;
  averageRepDurationSec: number | null;
  averageDepth: ProfileDepthClass | null;
  /** Defined issue breakdown map; null if historical record lacked form frequency data. */
  feedbackFrequency: Record<ProfileFormIssueCode, number> | null;
  totalFormIssues: number | null;
  notes: string[];
}

export interface NormalizedSessionCollection {
  sessions: NormalizedWorkoutSession[];
  droppedCount: number;
}

const DEFAULT_ISSUES: Record<ProfileFormIssueCode, number> = {
  excessive_torso_lean: 0,
  knee_alignment_deviation: 0,
  left_right_asymmetry: 0,
  incomplete_depth: 0,
  unstable_tracking: 0,
};

function normalizeFeedbackFrequency(
  raw: unknown,
): { map: Record<ProfileFormIssueCode, number>; total: number } | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const source = raw as Record<string, unknown>;
  const map: Record<ProfileFormIssueCode, number> = { ...DEFAULT_ISSUES };
  let sawNumericKey = false;
  let total = 0;

  for (const key of Object.keys(DEFAULT_ISSUES) as ProfileFormIssueCode[]) {
    const val = source[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      map[key] = Math.round(val);
      total += map[key];
      sawNumericKey = true;
    }
  }

  return sawNumericKey ? { map, total } : null;
}

/**
 * Separates raw storage retrieval and sanitization from deterministic profile math.
 * Filters corrupted or incomplete legacy records, preserves unavailable metrics as null,
 * deduplicates session IDs, enforces the 100-session cap, and sorts oldest -> newest.
 */
export function normalizeSessionHistory(
  rawRecords: readonly unknown[],
  maxSessions = MAX_ANALYSIS_SESSIONS,
): NormalizedSessionCollection {
  const safeMax = Math.max(1, Math.min(MAX_ANALYSIS_SESSIONS, Math.floor(maxSessions)));
  const seenIds = new Set<string>();
  const normalized: NormalizedWorkoutSession[] = [];
  let droppedCount = 0;

  for (const record of rawRecords) {
    const parsed = StoredSessionInputSchema.safeParse(record);
    if (!parsed.success) {
      droppedCount += 1;
      continue;
    }

    const s = parsed.data;
    if (s.status !== 'completed') {
      droppedCount += 1;
      continue;
    }

    const timestampMs = Date.parse(s.timestampIso);
    if (Number.isNaN(timestampMs) || seenIds.has(s.id)) {
      droppedCount += 1;
      continue;
    }
    seenIds.add(s.id);

    const feedback = normalizeFeedbackFrequency(s.feedbackFrequency);
    const derivedTotalReps = s.validReps + s.incompleteReps;
    const totalRepetitions =
      typeof s.totalRepetitions === 'number'
        ? Math.max(s.totalRepetitions, derivedTotalReps)
        : derivedTotalReps;

    // A duration <= 0 in stored summaries indicates missing/unmeasured duration rather than a 0-second set.
    const durationSec =
      typeof s.durationSec === 'number' && Number.isFinite(s.durationSec) && s.durationSec > 0
        ? Number(s.durationSec.toFixed(1))
        : null;

    const repDurationSec =
      typeof s.averageRepDurationSec === 'number' &&
      Number.isFinite(s.averageRepDurationSec) &&
      s.averageRepDurationSec > 0
        ? Number(s.averageRepDurationSec.toFixed(2))
        : null;

    const notes = s.notes
      .map((note) => note.trim())
      .filter((note) => note.length > 0);

    normalized.push({
      id: s.id,
      timestampIso: new Date(timestampMs).toISOString(),
      timestampMs,
      workoutType: s.workoutType,
      validReps: s.validReps,
      incompleteReps: s.incompleteReps,
      totalRepetitions,
      durationSec,
      averageTempoNotation: s.averageTempoNotation ?? null,
      averageRepDurationSec: repDurationSec,
      averageDepth: s.averageDepth ?? null,
      feedbackFrequency: feedback ? feedback.map : null,
      totalFormIssues: feedback ? feedback.total : null,
      notes,
    });
  }

  // Chronological order (oldest -> newest), then keep the most recent bounded window.
  normalized.sort((a, b) => a.timestampMs - b.timestampMs || a.id.localeCompare(b.id));
  const bounded =
    normalized.length > safeMax
      ? normalized.slice(normalized.length - safeMax)
      : normalized;

  return {
    sessions: bounded,
    droppedCount,
  };
}

export interface WorkoutHistoryRepository {
  getNormalizedSessions: (maxSessions?: number) => NormalizedSessionCollection;
}

/**
 * In-memory bounded summary repository backed by pre-normalized summary input records.
 */
export class BoundedSummaryRepository implements WorkoutHistoryRepository {
  private readonly rawRecords: readonly unknown[];

  constructor(rawRecords: readonly unknown[]) {
    this.rawRecords = rawRecords;
  }

  getNormalizedSessions(maxSessions = MAX_ANALYSIS_SESSIONS): NormalizedSessionCollection {
    return normalizeSessionHistory(this.rawRecords, maxSessions);
  }
}
