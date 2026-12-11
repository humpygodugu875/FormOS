import { createServer } from 'node:http';
import { beforeEach, describe, expect, it } from 'vitest';
import { fetchWorkoutRecommendation } from '../src/features/profile/trainingProfileClient';
import {
  InMemoryWorkoutStorageAdapter,
  type StoredWorkoutSession,
} from '../src/services/workoutStorage';
import { useAppStore } from '../src/stores/appStore';
import { loadServerEnv } from '../server/env';
import {
  generateWorkoutRecommendation,
  resolveRecommendationDecision,
} from '../server/recommendationEngine';
import {
  RecommendationConfigSchema,
  WorkoutRecommendationSchema,
} from '../server/recommendationTypes';
import { analyzeTrainingProfile } from '../server/trainingProfileAnalyzer';
import {
  handleFormosHttpRequest,
  RECOMMENDATION_EVALUATE_PATH,
} from '../server/trainingProfileRoute';

const NOW_ISO = '2026-12-10T12:00:00.000Z';

function makeSession(
  idx: number,
  overrides: Partial<StoredWorkoutSession> = {},
): StoredWorkoutSession {
  const baseMs = Date.parse('2026-11-28T10:00:00.000Z') + idx * 3 * 86_400_000;
  return {
    id: `rec-sess-${idx}`,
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

describe('Phase 3D.2.1 — Adaptive Workout Recommendation Decision Engine', () => {
  beforeEach(() => {
    useAppStore.getState().resetSquatSession(Date.now());
  });

  it('1. recommends conservative 8-rep beginner starting point for zero workout sessions', () => {
    const profile = analyzeTrainingProfile([], NOW_ISO);
    const rec = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('beginner_starting_point');
    expect(rec.suggestedRepTarget).toBe(8);
    expect(rec.previousRepTarget).toBe(10);
    expect(rec.confidence).toBe('low');
    expect(rec.requiresUserApproval).toBe(true);
    expect(rec.recommendationStatus).toBe('pending_approval');
    expect(rec.warnings[0]).toContain('Starting target suggestion');
  });

  it('2. returns insufficient_data without progression for one completed session', () => {
    const profile = analyzeTrainingProfile([makeSession(1, { validReps: 12 })], NOW_ISO);
    const rec = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('insufficient_data');
    expect(rec.suggestedRepTarget).toBeLessThanOrEqual(10);
    expect(rec.confidence).toBe('low');
    expect(rec.requiresUserApproval).toBe(true);
  });

  it('3. returns insufficient_data for two sessions (below default 3-session minimum)', () => {
    const profile = analyzeTrainingProfile(
      [makeSession(1, { validReps: 8 }), makeSession(2, { validReps: 12 })],
      NOW_ISO,
    );
    const rec = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('insufficient_data');
    expect(rec.suggestedRepTarget).toBe(8);
    expect(rec.supportingEvidence.minimum_sessions_required).toBe(3);
  });

  it('4. recommends conservative +1 progression on sustained improving performance with stable form', () => {
    const profile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 8, totalRepetitions: 8 }),
        makeSession(2, { validReps: 9, totalRepetitions: 9 }),
        makeSession(3, { validReps: 11, totalRepetitions: 11 }),
        makeSession(4, { validReps: 12, totalRepetitions: 12 }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('progression');
    expect(rec.suggestedRepTarget).toBe(11);
    expect(rec.previousRepTarget).toBe(10);
    expect(rec.recommendationStatus).toBe('pending_approval');
  });

  it('5. recommends maintenance when repetition and form performance are stable', () => {
    const profile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 10 }),
        makeSession(2, { validReps: 10 }),
        makeSession(3, { validReps: 10 }),
        makeSession(4, { validReps: 10 }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('maintenance');
    expect(rec.suggestedRepTarget).toBe(10);
  });

  it('6. recommends conservative reduced_target on sustained rep decline', () => {
    const profile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 14, totalRepetitions: 14 }),
        makeSession(2, { validReps: 13, totalRepetitions: 13 }),
        makeSession(3, { validReps: 9, totalRepetitions: 10 }),
        makeSession(4, { validReps: 8, totalRepetitions: 10 }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(profile, 12, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('reduced_target');
    expect(rec.suggestedRepTarget).toBe(10);
    expect(rec.suggestedRepTarget).toBeLessThan(12);
  });

  it('7. refuses progression and warns when performance metrics are missing', () => {
    const legacyNoForm = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 8, averageDepth: null, feedbackFrequency: undefined }),
        makeSession(2, { validReps: 9, averageDepth: null, feedbackFrequency: undefined }),
        makeSession(3, { validReps: 11, averageDepth: null, feedbackFrequency: undefined }),
        makeSession(4, { validReps: 13, averageDepth: null, feedbackFrequency: undefined }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(legacyNoForm, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('maintenance');
    expect(rec.suggestedRepTarget).toBe(10);
    expect(rec.warnings.some((w) => w.includes('Form-quality trend history'))).toBe(true);
  });

  it('8. handles incomplete historical records safely without fabricating progress', () => {
    const incompleteProfile = analyzeTrainingProfile(
      [
        null,
        { id: 'bad-1', timestampIso: 'bad', workoutType: 'squat', validReps: 10 },
        makeSession(1, { validReps: 9, durationSec: 0, averageDepth: null }),
        makeSession(2, { validReps: 9, durationSec: 0, averageDepth: null }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(incompleteProfile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('insufficient_data');
    expect(rec.dataCompleteness).toBe('limited');
    expect(rec.suggestedRepTarget).toBeLessThanOrEqual(10);
  });

  it('9. blocks progression when poor form trend indicates regression even if reps rise', () => {
    const poorFormProfile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 8, totalRepetitions: 8 }),
        makeSession(2, { validReps: 9, totalRepetitions: 9 }),
        makeSession(3, {
          validReps: 12,
          totalRepetitions: 12,
          feedbackFrequency: {
            excessive_torso_lean: 4,
            knee_alignment_deviation: 2,
            left_right_asymmetry: 0,
            incomplete_depth: 0,
            unstable_tracking: 0,
          },
        }),
        makeSession(4, {
          validReps: 14,
          totalRepetitions: 14,
          feedbackFrequency: {
            excessive_torso_lean: 5,
            knee_alignment_deviation: 2,
            left_right_asymmetry: 0,
            incomplete_depth: 0,
            unstable_tracking: 0,
          },
        }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(poorFormProfile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('reduced_target');
    expect(rec.suggestedRepTarget).toBeLessThan(10);
    expect(rec.warnings.some((w) => w.includes('blocking target increases'))).toBe(true);
  });

  it('10. flags recovery_consideration on excessive tightly spaced recent training frequency without medical diagnosis', () => {
    const baseMs = Date.parse('2026-12-05T10:00:00.000Z');
    const denseSessions = Array.from({ length: 5 }, (_, idx) =>
      makeSession(idx + 1, {
        id: `dense-${idx}`,
        timestampIso: new Date(baseMs + idx * 18 * 3_600_000).toISOString(),
        validReps: 10,
      }),
    );
    const profile = analyzeTrainingProfile(denseSessions, NOW_ISO);
    const rec = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('recovery_consideration');
    expect(rec.suggestedRepTarget).toBe(10);
    expect(rec.rationale.toLowerCase()).not.toContain('injury');
    expect(rec.warnings.some((w) => w.includes('Scheduling consideration only'))).toBe(true);
  });

  it('11. respects configured safe target ceiling and refuses to exceed maxSafeRepTarget', () => {
    const profile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 15 }),
        makeSession(2, { validReps: 18 }),
        makeSession(3, { validReps: 22 }),
        makeSession(4, { validReps: 25 }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(
      profile,
      25,
      { maxSafeRepTarget: 25 },
      NOW_ISO,
    );

    expect(rec.recommendationCategory).toBe('maintenance');
    expect(rec.suggestedRepTarget).toBe(25);
    expect(rec.warnings.some((w) => w.includes('maximum safe rep target (25)'))).toBe(true);
  });

  it('12. honors configurable thresholds predictably', () => {
    const profile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 6 }),
        makeSession(2, { validReps: 8 }),
        makeSession(3, { validReps: 10 }),
        makeSession(4, { validReps: 12 }),
      ],
      NOW_ISO,
    );

    const customRec = generateWorkoutRecommendation(
      profile,
      10,
      {
        minSessionsForProgression: 4,
        progressionIncrementReps: 2,
        maxSafeRepTarget: 30,
      },
      NOW_ISO,
    );
    expect(customRec.recommendationCategory).toBe('progression');
    expect(customRec.suggestedRepTarget).toBe(12);

    const emptyProfile = analyzeTrainingProfile([], NOW_ISO);
    const customBeginner = generateWorkoutRecommendation(
      emptyProfile,
      10,
      { beginnerStartingReps: 6 },
      NOW_ISO,
    );
    expect(customBeginner.suggestedRepTarget).toBe(6);
  });

  it('13. rejects invalid recommendation configurations cleanly via Zod', () => {
    expect(() =>
      RecommendationConfigSchema.parse({ minSafeRepTarget: 20, maxSafeRepTarget: 10 }),
    ).toThrow();
    expect(() =>
      RecommendationConfigSchema.parse({ progressionIncrementReps: -1 }),
    ).toThrow();
    expect(() =>
      RecommendationConfigSchema.parse({ beginnerStartingReps: 2, minSafeRepTarget: 5 }),
    ).toThrow();
  });

  it('14. rejects invalid or auto-approved recommendation outputs via WorkoutRecommendationSchema', () => {
    const valid = generateWorkoutRecommendation(analyzeTrainingProfile([], NOW_ISO), 10, undefined, NOW_ISO);

    const autoApprovedBypass = { ...valid, requiresUserApproval: false };
    expect(WorkoutRecommendationSchema.safeParse(autoApprovedBypass).success).toBe(false);

    const zeroTarget = { ...valid, suggestedRepTarget: 0 };
    expect(WorkoutRecommendationSchema.safeParse(zeroTarget).success).toBe(false);
  });

  it('15. produces identical deterministic results for identical inputs and timestamp', () => {
    const profile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 8 }),
        makeSession(2, { validReps: 9 }),
        makeSession(3, { validReps: 11 }),
        makeSession(4, { validReps: 12 }),
      ],
      NOW_ISO,
    );

    const first = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);
    const second = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);

    expect(first).toEqual(second);
  });

  it('16–17. never mutates active workout state or stored workout history during generation', () => {
    const initialSessions = [
      makeSession(1, { validReps: 8 }),
      makeSession(2, { validReps: 9 }),
      makeSession(3, { validReps: 12 }),
      makeSession(4, { validReps: 14 }),
    ];
    const storage = new InMemoryWorkoutStorageAdapter(initialSessions);
    const profile = analyzeTrainingProfile(storage.loadSessions(), NOW_ISO);

    const storeBefore = { ...useAppStore.getState().workout };
    const rec = generateWorkoutRecommendation(profile, storeBefore.targetReps, undefined, NOW_ISO);

    expect(rec.recommendationCategory).toBe('progression');
    expect(rec.suggestedRepTarget).toBe(11);
    expect(useAppStore.getState().workout).toEqual(storeBefore);
    expect(useAppStore.getState().workout.status).toBe('idle');
    expect(useAppStore.getState().workout.targetReps).toBe(10);
    expect(storage.loadSessions()).toEqual(initialSessions);
  });

  it('18. supports explicit user approval and dismissal via scoped target update & backend endpoint', async () => {
    const profile = analyzeTrainingProfile(
      [
        makeSession(1, { validReps: 8 }),
        makeSession(2, { validReps: 9 }),
        makeSession(3, { validReps: 12 }),
        makeSession(4, { validReps: 14 }),
      ],
      NOW_ISO,
    );

    const rec = generateWorkoutRecommendation(profile, 10, undefined, NOW_ISO);
    expect(rec.suggestedRepTarget).toBe(11);

    // Rejects applying an already-dismissed recommendation
    const dismissed = resolveRecommendationDecision(rec, 'dismiss');
    expect(dismissed.ok).toBe(true);
    if (dismissed.ok) {
      expect(dismissed.updated.recommendationStatus).toBe('dismissed');
      expect(useAppStore.getState().applyApprovedWorkoutTarget(dismissed.updated)).toBe(false);
      expect(useAppStore.getState().workout.targetReps).toBe(10);
    }

    // Explicit approval of pending recommendation updates targetReps cleanly
    const applied = useAppStore.getState().applyApprovedWorkoutTarget(rec);
    expect(applied).toBe(true);
    expect(useAppStore.getState().workout.targetReps).toBe(11);
    expect(useAppStore.getState().workout.status).toBe('idle');

    // Verify backend HTTP endpoint /api/recommendations/evaluate works end-to-end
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
      const apiRec = await fetchWorkoutRecommendation(profile, 11, {
        referenceNowIso: NOW_ISO,
        fetchImpl: (input, init) => {
          const url = typeof input === 'string' ? `${baseUrl}${input}` : input;
          return fetch(url, init);
        },
      });
      expect(apiRec.recommendationCategory).toBe('progression');
      expect(apiRec.suggestedRepTarget).toBe(12);

      // Invalid payload rejected cleanly with 400
      const invalidRes = await fetch(`${baseUrl}${RECOMMENDATION_EVALUATE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentTargetReps: 0 }),
      });
      expect(invalidRes.status).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
