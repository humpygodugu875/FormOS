import { createServer } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionExecutor } from '../src/features/agent/actionExecutor';
import { ConfirmationGate } from '../src/features/agent/confirmationGate';
import { fetchTrainingProfile } from '../src/features/profile/trainingProfileClient';
import {
  InMemoryWorkoutStorageAdapter,
  persistCompletedSquatSession,
  type StoredWorkoutSession,
  type WorkoutStorageAdapter,
} from '../src/services/workoutStorage';
import { initialSquatSnapshot, useAppStore } from '../src/stores/appStore';
import { loadServerEnv } from '../server/env';
import { analyzeTrainingProfile } from '../server/trainingProfileAnalyzer';
import { normalizeSessionHistory } from '../server/trainingProfileRepository';
import {
  handleFormosHttpRequest,
  TRAINING_PROFILE_ANALYZE_PATH,
} from '../server/trainingProfileRoute';

const NOW_ISO = '2026-12-10T12:00:00.000Z';

function makeStoredSession(
  idx: number,
  overrides: Partial<StoredWorkoutSession> = {},
): StoredWorkoutSession {
  const baseMs = Date.parse('2026-11-25T10:00:00.000Z') + idx * 2 * 86_400_000;
  return {
    id: `sess-${idx}`,
    timestampIso: new Date(baseMs).toISOString(),
    workoutType: 'squat',
    validReps: 10,
    incompleteReps: 0,
    totalRepetitions: 10,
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
    ...overrides,
  };
}

describe('Phase 3D.1 — Training Profile Analyzer, Repository, API & Persistence', () => {
  beforeEach(() => {
    useAppStore.getState().resetSquatSession(Date.now());
  });

  it('1. handles a new user with zero workouts cleanly without fabricating values', () => {
    const profile = analyzeTrainingProfile([], NOW_ISO);

    expect(profile.dataCompleteness).toBe('empty');
    expect(profile.overview.totalCompletedWorkouts).toBe(0);
    expect(profile.overview.totalValidRepetitions).toBe(0);
    expect(profile.overview.totalDurationSec).toBeNull();
    expect(profile.overview.averageWorkoutDurationSec).toBeNull();
    expect(profile.frequency.consistencyStatus).toBe('insufficient_data');
    expect(profile.frequency.workoutsPerWeekAvg).toBeNull();
    expect(profile.personalRecordProgression.maxRepetitions.value).toBeNull();
    expect(profile.performanceTrends.repetitionsTrend.direction).toBe('insufficient_data');
    expect(profile.recentPerformance.sessionCount).toBe(0);
    expect(profile.insights[0].category).toBe('data_sufficiency');
    expect(profile.insights[0].reliable).toBe(false);
  });

  it('2. analyzes one completed workout accurately while keeping trends insufficient', () => {
    const s1 = makeStoredSession(1, {
      timestampIso: '2026-12-09T10:00:00.000Z',
      validReps: 8,
      incompleteReps: 1,
      totalRepetitions: 9,
      durationSec: 45,
      averageDepth: 'Moderate',
    });

    const profile = analyzeTrainingProfile([s1], NOW_ISO);

    expect(profile.dataCompleteness).toBe('limited');
    expect(profile.overview.totalCompletedWorkouts).toBe(1);
    expect(profile.overview.totalValidRepetitions).toBe(8);
    expect(profile.overview.totalIncompleteRepetitions).toBe(1);
    expect(profile.overview.averageWorkoutDurationSec).toBe(45);
    expect(profile.frequency.workoutsLast7Days).toBe(1);
    expect(profile.frequency.consistencyStatus).toBe('insufficient_data');
    expect(profile.personalRecordProgression.maxRepetitions.value).toBe(8);
    expect(profile.performanceTrends.repetitionsTrend.direction).toBe('insufficient_data');
    expect(
      profile.insights.some((i) => i.category === 'data_sufficiency' && !i.reliable),
    ).toBe(true);
  });

  it('3. aggregates multiple completed workouts accurately', () => {
    const sessions = [
      makeStoredSession(1, { validReps: 8, durationSec: 40 }),
      makeStoredSession(2, { validReps: 10, durationSec: 50 }),
      makeStoredSession(3, { validReps: 10, durationSec: 60 }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.dataCompleteness).toBe('sufficient');
    expect(profile.overview.totalCompletedWorkouts).toBe(3);
    expect(profile.overview.totalValidRepetitions).toBe(28);
    expect(profile.overview.totalDurationSec).toBe(150);
    expect(profile.overview.averageWorkoutDurationSec).toBe(50);
    expect(profile.exerciseHistory.exercises).toHaveLength(1);
    expect(profile.exerciseHistory.exercises[0].totalValidReps).toBe(28);
  });

  it('4. detects improving repetition performance and generates supporting insight', () => {
    const sessions = [
      makeStoredSession(1, { validReps: 6, totalRepetitions: 6 }),
      makeStoredSession(2, { validReps: 7, totalRepetitions: 7 }),
      makeStoredSession(3, { validReps: 11, totalRepetitions: 11 }),
      makeStoredSession(4, { validReps: 13, totalRepetitions: 13 }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.performanceTrends.repetitionsTrend.direction).toBe('improving');
    expect(profile.performanceTrends.repetitionsTrend.baselineAvg).toBe(6.5);
    expect(profile.performanceTrends.repetitionsTrend.recentAvg).toBe(12);
    expect(
      profile.insights.some(
        (i) => i.id === 'insight-reps-improving' && i.reliable && i.sentiment === 'positive',
      ),
    ).toBe(true);
  });

  it('5. detects declining repetition and form-quality performance honestly', () => {
    const sessions = [
      makeStoredSession(1, {
        validReps: 15,
        totalRepetitions: 15,
        feedbackFrequency: {
          excessive_torso_lean: 0,
          knee_alignment_deviation: 0,
          left_right_asymmetry: 0,
          incomplete_depth: 0,
          unstable_tracking: 0,
        },
      }),
      makeStoredSession(2, {
        validReps: 14,
        totalRepetitions: 14,
        feedbackFrequency: {
          excessive_torso_lean: 1,
          knee_alignment_deviation: 0,
          left_right_asymmetry: 0,
          incomplete_depth: 0,
          unstable_tracking: 0,
        },
      }),
      makeStoredSession(3, {
        validReps: 9,
        totalRepetitions: 10,
        feedbackFrequency: {
          excessive_torso_lean: 3,
          knee_alignment_deviation: 0,
          left_right_asymmetry: 0,
          incomplete_depth: 1,
          unstable_tracking: 0,
        },
      }),
      makeStoredSession(4, {
        validReps: 8,
        totalRepetitions: 10,
        feedbackFrequency: {
          excessive_torso_lean: 4,
          knee_alignment_deviation: 1,
          left_right_asymmetry: 0,
          incomplete_depth: 1,
          unstable_tracking: 0,
        },
      }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.performanceTrends.repetitionsTrend.direction).toBe('declining');
    expect(profile.performanceTrends.formQualityTrend.direction).toBe('declining');
    expect(profile.performanceTrends.formQualityTrend.mostFrequentIssue).toBe(
      'excessive_torso_lean',
    );
    expect(profile.insights.some((i) => i.id === 'insight-reps-declining')).toBe(true);
    expect(profile.insights.some((i) => i.id === 'insight-form-issues-up')).toBe(true);
  });

  it('6. detects stable performance when reps stay within variance band', () => {
    const sessions = [
      makeStoredSession(1, { validReps: 10, totalRepetitions: 10, averageDepth: 'Moderate' }),
      makeStoredSession(2, { validReps: 10, totalRepetitions: 10, averageDepth: 'Moderate' }),
      makeStoredSession(3, { validReps: 10, totalRepetitions: 10, averageDepth: 'Moderate' }),
      makeStoredSession(4, { validReps: 10, totalRepetitions: 10, averageDepth: 'Moderate' }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.performanceTrends.repetitionsTrend.direction).toBe('stable');
    expect(profile.performanceTrends.depthTrend.direction).toBe('stable');
  });

  it('7. handles missing squat-depth measurements cleanly without guessing', () => {
    const sessions = [
      makeStoredSession(1, { averageDepth: null, validReps: 8 }),
      makeStoredSession(2, { averageDepth: null, validReps: 10 }),
      makeStoredSession(3, { averageDepth: null, validReps: 12 }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.performanceTrends.depthTrend.direction).toBe('insufficient_data');
    expect(profile.performanceTrends.depthTrend.recentAvg).toBeNull();
    expect(profile.personalRecordProgression.bestSquatDepth.value).toBeNull();
    expect(profile.recentPerformance.averageDepth).toBeNull();
  });

  it('8. handles missing tempo measurements cleanly', () => {
    const sessions = [
      makeStoredSession(1, { averageTempoNotation: null, averageRepDurationSec: null }),
      makeStoredSession(2, { averageTempoNotation: null, averageRepDurationSec: null }),
      makeStoredSession(3, { averageTempoNotation: null, averageRepDurationSec: null }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);
    expect(profile.recentPerformance.averageTempoNotation).toBeNull();
  });

  it('9. treats zero or unavailable duration as null rather than distorting duration averages', () => {
    const sessions = [
      makeStoredSession(1, { durationSec: 0 }),
      makeStoredSession(2, { durationSec: 0 }),
      makeStoredSession(3, { durationSec: 0 }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.overview.totalDurationSec).toBeNull();
    expect(profile.overview.averageWorkoutDurationSec).toBeNull();
    expect(profile.overview.measuredDurationSessions).toBe(0);
    expect(profile.performanceTrends.durationTrend.direction).toBe('insufficient_data');
  });

  it('10. filters out corrupted historical records while keeping valid ones', () => {
    const rawMixed: unknown[] = [
      null,
      'corrupt-entry',
      { id: 'bad-negative', timestampIso: NOW_ISO, workoutType: 'squat', validReps: -5 },
      { id: 'bad-date', timestampIso: 'not-a-date', workoutType: 'squat', validReps: 10 },
      makeStoredSession(1, { validReps: 9 }),
      makeStoredSession(1, { validReps: 99 }), // duplicate id ignored
      makeStoredSession(2, { validReps: 11 }),
    ];

    const normalized = normalizeSessionHistory(rawMixed);
    expect(normalized.sessions).toHaveLength(2);
    expect(normalized.droppedCount).toBe(5);

    const profile = analyzeTrainingProfile(rawMixed, NOW_ISO);
    expect(profile.analyzedSessionCount).toBe(2);
    expect(profile.droppedCorruptedCount).toBe(5);
  });

  it('11. tracks chronological personal record progression across reps and depth', () => {
    const sessions = [
      makeStoredSession(1, { id: 's1', validReps: 6, averageDepth: 'Shallow' }),
      makeStoredSession(2, { id: 's2', validReps: 10, averageDepth: 'Moderate' }),
      makeStoredSession(3, { id: 's3', validReps: 9, averageDepth: 'Deep' }),
      makeStoredSession(4, { id: 's4', validReps: 14, averageDepth: 'Moderate' }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.personalRecordProgression.maxRepetitions).toMatchObject({
      value: 14,
      sessionId: 's4',
    });
    expect(profile.personalRecordProgression.bestSquatDepth).toMatchObject({
      value: 'Deep',
      sessionId: 's3',
    });
    expect(profile.personalRecordProgression.progression.map((p) => `${p.metric}:${p.value}`)).toEqual([
      'max_repetitions:6',
      'best_squat_depth:Shallow',
      'max_repetitions:10',
      'best_squat_depth:Moderate',
      'best_squat_depth:Deep',
      'max_repetitions:14',
    ]);
  });

  it('12. identifies consistent workout frequency over regular intervals', () => {
    const sessions = [
      makeStoredSession(1, { id: 'c1', timestampIso: '2026-11-30T10:00:00.000Z' }),
      makeStoredSession(2, { id: 'c2', timestampIso: '2026-12-03T10:00:00.000Z' }),
      makeStoredSession(3, { id: 'c3', timestampIso: '2026-12-06T10:00:00.000Z' }),
      makeStoredSession(4, { id: 'c4', timestampIso: '2026-12-09T10:00:00.000Z' }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.frequency.consistencyStatus).toBe('consistent');
    expect(profile.frequency.workoutsLast14Days).toBe(4);
    expect(profile.frequency.averageDaysBetweenWorkouts).toBe(3);
  });

  it('13. identifies inconsistent workout frequency when gaps vary widely or are stale', () => {
    const sessions = [
      makeStoredSession(1, { id: 'i1', timestampIso: '2026-10-01T10:00:00.000Z' }),
      makeStoredSession(2, { id: 'i2', timestampIso: '2026-10-02T10:00:00.000Z' }),
      makeStoredSession(3, { id: 'i3', timestampIso: '2026-11-10T10:00:00.000Z' }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.frequency.consistencyStatus).toBe('inconsistent');
    expect(profile.insights.some((i) => i.id === 'insight-frequency-inconsistent')).toBe(true);
  });

  it('14. aggregates saved notes with correct session IDs and timestamps', () => {
    const sessions = [
      makeStoredSession(1, { id: 'n1', notes: ['Felt strong on bottom pause.', ''] }),
      makeStoredSession(2, { id: 'n2', notes: ['Kept torso upright'] }),
    ];

    const profile = analyzeTrainingProfile(sessions, NOW_ISO);

    expect(profile.trainingNotes.totalNotes).toBe(2);
    expect(profile.trainingNotes.items.map((n) => `${n.sessionId}:${n.note}`)).toEqual([
      'n2:Kept torso upright',
      'n1:Felt strong on bottom pause.',
    ]);
  });

  it('15. sorts out-of-order workout records chronologically before trend/PR calculations', () => {
    const newer = makeStoredSession(3, {
      id: 'newer',
      timestampIso: '2026-12-09T10:00:00.000Z',
      validReps: 14,
    });
    const middle = makeStoredSession(2, {
      id: 'middle',
      timestampIso: '2026-12-05T10:00:00.000Z',
      validReps: 10,
    });
    const older = makeStoredSession(1, {
      id: 'older',
      timestampIso: '2026-12-01T10:00:00.000Z',
      validReps: 6,
    });

    const profile = analyzeTrainingProfile([newer, older, middle], NOW_ISO);

    expect(profile.overview.firstWorkoutAtIso).toBe('2026-12-01T10:00:00.000Z');
    expect(profile.overview.latestWorkoutAtIso).toBe('2026-12-09T10:00:00.000Z');
    expect(profile.performanceTrends.repetitionsTrend.direction).toBe('improving');
    expect(profile.exerciseHistory.recentSessions.map((s) => s.id)).toEqual([
      'newer',
      'middle',
      'older',
    ]);
  });

  it('16–20. validates API requests strictly (invalid body, negative reps, >100 sessions, malformed JSON, null preservation)', async () => {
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
      // 16. Invalid API request shape (missing sessions)
      const badShapeRes = await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recentWindowSize: 5 }),
      });
      expect(badShapeRes.status).toBe(400);

      // Invalid timestamp rejected
      const badTsRes = await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessions: [makeStoredSession(1, { timestampIso: 'invalid-iso-date' })],
        }),
      });
      expect(badTsRes.status).toBe(400);

      // 17. Negative repetition rejection
      const negRepsRes = await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessions: [makeStoredSession(1, { validReps: -2 })],
        }),
      });
      expect(negRepsRes.status).toBe(400);

      // 18. More than 100 sessions rejection
      const over100 = Array.from({ length: 101 }, (_, idx) =>
        makeStoredSession(idx + 1, { id: `over-${idx}` }),
      );
      const tooManyRes = await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessions: over100 }),
      });
      expect(tooManyRes.status).toBe(400);

      // 19. Malformed JSON handling
      const malformedRes = await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      });
      expect(malformedRes.status).toBe(400);
      expect(await malformedRes.json()).toMatchObject({ error: 'INVALID_JSON' });

      // 19b. Enforces 64 KB request-body limit cleanly
      const hugeBody = JSON.stringify({
        sessions: [
          makeStoredSession(1, {
            notes: ['x'.repeat(70_000)],
          }),
        ],
      });
      const oversizedRes = await fetch(`${baseUrl}${TRAINING_PROFILE_ANALYZE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hugeBody,
      });
      expect(oversizedRes.status).toBe(413);
      expect(await oversizedRes.json()).toMatchObject({ error: 'PAYLOAD_TOO_LARGE' });

      // 20. Null measurements stay null over HTTP + fetchTrainingProfile client works cleanly
      const storage = new InMemoryWorkoutStorageAdapter([
        makeStoredSession(1, {
          id: 'null-check-1',
          averageDepth: null,
          averageTempoNotation: null,
          averageRepDurationSec: null,
          durationSec: 0,
        }),
      ]);
      const clientProfile = await fetchTrainingProfile({
        storage,
        referenceNowIso: NOW_ISO,
        fetchImpl: (input, init) => {
          const url = typeof input === 'string' ? `${baseUrl}${input}` : input;
          return fetch(url, init);
        },
      });
      expect(clientProfile.overview.averageWorkoutDurationSec).toBeNull();
      expect(clientProfile.personalRecordProgression.bestSquatDepth.value).toBeNull();
      expect(clientProfile.recentPerformance.averageTempoNotation).toBeNull();

      // Preserves /api/health
      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toMatchObject({ status: 'ok' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('21–24. supports manual persistence, duplicate prevention, failure honesty, and ActionExecutor compatibility', () => {
    const storage = new InMemoryWorkoutStorageAdapter();
    let savedMarker: string | null = null;

    // 21. Manual completed session persistence preserves ID, reps, and notes
    const firstSave = persistCompletedSquatSession(
      storage,
      {
        sessionId: 'manual-sess-1',
        squatSnapshot: {
          ...initialSquatSnapshot,
          validReps: 5,
          incompleteReps: 1,
          totalAttempts: 6,
        },
        activeDurationMs: 32_000,
        notes: ['Kept depth steady'],
        lastSavedSessionId: savedMarker,
        nowMs: 1_700_000_000_000,
      },
      (id) => {
        savedMarker = id;
      },
    );
    expect(firstSave.ok).toBe(true);
    expect(savedMarker).toBe('manual-sess-1');
    expect(storage.loadSessions()).toHaveLength(1);
    expect(storage.loadSessions()[0].notes).toEqual(['Kept depth steady']);

    // 22. Duplicate save prevention (same session ID never creates duplicate record)
    const duplicateSave = persistCompletedSquatSession(
      storage,
      {
        sessionId: 'manual-sess-1',
        squatSnapshot: { ...initialSquatSnapshot, validReps: 5 },
        activeDurationMs: 32_000,
        notes: ['Kept depth steady'],
        lastSavedSessionId: savedMarker,
        nowMs: 1_700_000_005_000,
      },
      vi.fn(),
    );
    expect(duplicateSave.ok).toBe(true);
    if (duplicateSave.ok) {
      expect(duplicateSave.alreadySaved).toBe(true);
    }
    expect(storage.loadSessions()).toHaveLength(1);

    // 23. Persistence failure reporting leaves active state intact & does not mark saved
    const failingStorage: WorkoutStorageAdapter = {
      loadSessions: () => [],
      saveSession: () => {
        throw new Error('Disk quota exceeded');
      },
      appendSessionNote: () => {
        throw new Error('Disk quota exceeded');
      },
    };
    const markFailSpy = vi.fn();
    const failSave = persistCompletedSquatSession(
      failingStorage,
      {
        sessionId: 'fail-sess-1',
        squatSnapshot: { ...initialSquatSnapshot, validReps: 4 },
        activeDurationMs: 20_000,
        notes: ['Important note'],
        lastSavedSessionId: null,
        nowMs: 1_700_000_010_000,
      },
      markFailSpy,
    );
    expect(failSave.ok).toBe(false);
    if (!failSave.ok) {
      expect(failSave.code).toBe('PERSISTENCE_FAILED');
      expect(failSave.message).toContain('Disk quota exceeded');
    }
    expect(markFailSpy).not.toHaveBeenCalled();

    // 24. Existing ActionExecutor end_workout flow remains intact and idempotent
    useAppStore.getState().setCameraStatus('active');
    useAppStore.getState().setPoseEngine({ modelStatus: 'ready', delegate: 'CPU' });
    const sessionId = useAppStore.getState().startWorkoutSession(10_000);
    useAppStore.getState().attachCurrentSessionNote('Voice note preserved');

    const gate = new ConfirmationGate(30_000);
    const executor = new ActionExecutor({
      getState: () => useAppStore.getState(),
      storage,
      confirmationGate: gate,
      now: () => 25_000,
    });

    const unconfirmedEnd = executor.execute('end_workout', { user_confirmed: true });
    expect(unconfirmedEnd.success).toBe(false);
    if (!unconfirmedEnd.success) {
      expect(unconfirmedEnd.code).toBe('CONFIRMATION_REQUIRED');
    }

    expect(gate.evaluateUserTranscript('yes please', true, 26_000)).toBe('confirmed');
    const confirmedEnd = executor.execute('end_workout', { user_confirmed: true });
    expect(confirmedEnd.success).toBe(true);
    expect(useAppStore.getState().lastSavedSessionId).toBe(sessionId);
    expect(storage.loadSessions().some((s) => s.id === sessionId)).toBe(true);
  });
});
