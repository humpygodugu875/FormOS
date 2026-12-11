import {
  MAX_RECOMMENDATION_RECORDS,
  StoredRecommendationRecordSchema,
  WorkoutRecommendationSchema,
  type ResolutionSource,
  type StoredRecommendationRecord,
  type WorkoutRecommendation,
} from '../../server/recommendationTypes';

export const RECOMMENDATION_STORAGE_KEY = 'formos.recommendations.v1';
export const TARGET_REPS_STORAGE_KEY = 'formos.target_reps.v1';
export const DEFAULT_TARGET_REPS = 10;
export const MIN_SAFE_TARGET_REPS = 1;
export const MAX_SAFE_TARGET_REPS = 50;

export interface RecommendationStorageAdapter {
  loadRecords: () => StoredRecommendationRecord[];
  saveRecords: (records: StoredRecommendationRecord[]) => void;
}

function isValidTargetInt(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Loads the persisted approved target repetitions from localStorage, falling back to
 * DEFAULT_TARGET_REPS (10) if absent, unparseable, or outside safe bounds.
 */
export function loadTargetRepsPreference(
  min = MIN_SAFE_TARGET_REPS,
  max = MAX_SAFE_TARGET_REPS,
): number {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_TARGET_REPS;
  }
  try {
    const raw = window.localStorage.getItem(TARGET_REPS_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_TARGET_REPS;
    }
    const parsedNum = Number(raw.trim());
    if (!isValidTargetInt(parsedNum, min, max)) {
      return DEFAULT_TARGET_REPS;
    }
    return parsedNum;
  } catch {
    return DEFAULT_TARGET_REPS;
  }
}

/**
 * Persists an explicitly approved target repetition count under formos.target_reps.v1.
 * Rejects non-integer or out-of-bounds values without modifying stored data.
 */
export function saveTargetRepsPreference(
  targetReps: number,
  min = MIN_SAFE_TARGET_REPS,
  max = MAX_SAFE_TARGET_REPS,
): boolean {
  if (!isValidTargetInt(targetReps, min, max)) {
    return false;
  }
  if (typeof window === 'undefined' || !window.localStorage) {
    return false;
  }
  try {
    window.localStorage.setItem(TARGET_REPS_STORAGE_KEY, String(targetReps));
    return true;
  } catch {
    return false;
  }
}

function sanitizeRecords(rawList: readonly unknown[]): StoredRecommendationRecord[] {
  const seenIds = new Set<string>();
  const valid: StoredRecommendationRecord[] = [];
  for (const item of rawList) {
    const parsed = StoredRecommendationRecordSchema.safeParse(item);
    if (!parsed.success) {
      continue;
    }
    if (seenIds.has(parsed.data.recommendationId)) {
      continue;
    }
    seenIds.add(parsed.data.recommendationId);
    valid.push(parsed.data);
    if (valid.length >= MAX_RECOMMENDATION_RECORDS) {
      break;
    }
  }
  return valid;
}

/**
 * Browser LocalStorage persistence adapter for recommendation lifecycle records.
 * Filters malformed/legacy entries on load and enforces the 100-record cap on write.
 */
export class LocalStorageRecommendationAdapter implements RecommendationStorageAdapter {
  private readonly key: string;

  constructor(key = RECOMMENDATION_STORAGE_KEY) {
    this.key = key;
  }

  loadRecords(): StoredRecommendationRecord[] {
    if (typeof window === 'undefined' || !window.localStorage) {
      return [];
    }
    try {
      const raw = window.localStorage.getItem(this.key);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return sanitizeRecords(parsed);
    } catch {
      return [];
    }
  }

  saveRecords(records: StoredRecommendationRecord[]): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      throw new Error('Browser localStorage is unavailable.');
    }
    const sanitized = sanitizeRecords(records).slice(0, MAX_RECOMMENDATION_RECORDS);
    window.localStorage.setItem(this.key, JSON.stringify(sanitized));
  }
}

/**
 * Deterministic in-memory recommendation storage adapter for unit tests.
 */
export class InMemoryRecommendationStorageAdapter implements RecommendationStorageAdapter {
  private records: StoredRecommendationRecord[];

  constructor(initialRecords: readonly unknown[] = []) {
    this.records = sanitizeRecords(initialRecords);
  }

  loadRecords(): StoredRecommendationRecord[] {
    return this.records.map((r) => ({
      ...r,
      supportingEvidence: { ...r.supportingEvidence },
      warnings: [...r.warnings],
    }));
  }

  saveRecords(records: StoredRecommendationRecord[]): void {
    this.records = sanitizeRecords(records).slice(0, MAX_RECOMMENDATION_RECORDS);
  }
}

export const defaultRecommendationStorage = new LocalStorageRecommendationAdapter();

export type RecordRecommendationResult =
  | {
      ok: true;
      record: StoredRecommendationRecord;
      alreadyExists: boolean;
      supersededCount: number;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Idempotently persists an evaluated WorkoutRecommendation as pending_approval,
 * superseding older unapproved pending records cleanly and capping storage at 100 items.
 */
export function recordEvaluatedRecommendation(
  storage: RecommendationStorageAdapter,
  recommendation: WorkoutRecommendation,
  analyzedSessionCount: number,
  nowIso: string = new Date().toISOString(),
): RecordRecommendationResult {
  const parsed = WorkoutRecommendationSchema.safeParse(recommendation);
  if (!parsed.success) {
    return { ok: false, error: 'Malformed recommendation record cannot be stored.' };
  }
  if (!Number.isInteger(analyzedSessionCount) || analyzedSessionCount < 0) {
    return { ok: false, error: 'analyzedSessionCount must be a non-negative integer.' };
  }
  const parsedNowMs = Date.parse(nowIso);
  if (Number.isNaN(parsedNowMs)) {
    return { ok: false, error: 'nowIso must be a valid ISO timestamp.' };
  }
  const safeNowIso = new Date(parsedNowMs).toISOString();

  const existing = storage.loadRecords();

  const sameId = existing.find((r) => r.recommendationId === parsed.data.recommendationId);
  if (sameId) {
    return { ok: true, record: sameId, alreadyExists: true, supersededCount: 0 };
  }

  // Prevent duplicate pending entries for the exact same workout snapshot, category, and target.
  const samePending = existing.find(
    (r) =>
      r.recommendationStatus === 'pending_approval' &&
      r.analyzedSessionCount === analyzedSessionCount &&
      r.recommendationCategory === parsed.data.recommendationCategory &&
      r.suggestedRepTarget === parsed.data.suggestedRepTarget,
  );
  if (samePending) {
    return { ok: true, record: samePending, alreadyExists: true, supersededCount: 0 };
  }

  let supersededCount = 0;
  const updatedExisting = existing.map((item): StoredRecommendationRecord => {
    if (item.recommendationStatus === 'pending_approval') {
      supersededCount += 1;
      return {
        ...item,
        recommendationStatus: 'superseded',
        resolvedAtIso: safeNowIso,
        resolutionSource: 'system',
      };
    }
    return item;
  });

  const newRecord: StoredRecommendationRecord = StoredRecommendationRecordSchema.parse({
    ...parsed.data,
    recommendationStatus: 'pending_approval',
    analyzedSessionCount,
    resolvedAtIso: null,
    resolutionSource: null,
  });

  const nextRecords = [newRecord, ...updatedExisting].slice(0, MAX_RECOMMENDATION_RECORDS);
  try {
    storage.saveRecords(nextRecords);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to persist recommendation.',
    };
  }

  return {
    ok: true,
    record: newRecord,
    alreadyExists: false,
    supersededCount,
  };
}

export type TransitionRecommendationResult =
  | { ok: true; record: StoredRecommendationRecord }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_STATE' | 'STORAGE_ERROR'; error: string };

/**
 * Transitions an existing pending recommendation to approved, dismissed, or superseded.
 * Never alters already-resolved records or fabricates new entries.
 */
export function transitionRecommendationLifecycle(
  storage: RecommendationStorageAdapter,
  recommendationId: string,
  nextStatus: 'approved' | 'dismissed' | 'superseded',
  source: ResolutionSource,
  nowIso: string = new Date().toISOString(),
): TransitionRecommendationResult {
  if (!recommendationId || !recommendationId.trim()) {
    return { ok: false, code: 'NOT_FOUND', error: 'Recommendation ID is required.' };
  }
  const parsedNowMs = Date.parse(nowIso);
  const safeNowIso = Number.isNaN(parsedNowMs)
    ? new Date().toISOString()
    : new Date(parsedNowMs).toISOString();

  const existing = storage.loadRecords();
  const index = existing.findIndex((r) => r.recommendationId === recommendationId);
  if (index === -1) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      error: `Recommendation "${recommendationId}" was not found in storage.`,
    };
  }

  const current = existing[index];
  if (current.recommendationStatus !== 'pending_approval') {
    return {
      ok: false,
      code: 'INVALID_STATE',
      error: `Cannot transition recommendation from "${current.recommendationStatus}" to "${nextStatus}".`,
    };
  }

  const updated: StoredRecommendationRecord = StoredRecommendationRecordSchema.parse({
    ...current,
    recommendationStatus: nextStatus,
    resolvedAtIso: safeNowIso,
    resolutionSource: source,
  });

  const nextList = [...existing];
  nextList[index] = updated;
  try {
    storage.saveRecords(nextList);
  } catch (error) {
    return {
      ok: false,
      code: 'STORAGE_ERROR',
      error: error instanceof Error ? error.message : 'Failed to update recommendation status.',
    };
  }

  return { ok: true, record: updated };
}
