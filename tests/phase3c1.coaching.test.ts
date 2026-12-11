import { describe, expect, it } from 'vitest';
import { CoachingDecisionEngine } from '../src/engines/coachingEngine';
import type { CoachingEvaluationInput } from '../src/engines/coachingTypes';
import type { CompletedSquatRep, SquatLiveSnapshot } from '../src/engines/squatTypes';
import { initialSquatSnapshot } from '../src/stores/appStore';

function makeRep(
  repNumber: number,
  overrides: Partial<CompletedSquatRep> = {},
): CompletedSquatRep {
  return {
    repNumber,
    timestampMs: repNumber * 4000,
    minKneeAngleDeg: 95,
    maxHipDisplacement: 0.14,
    depth: 'Moderate',
    tempo: {
      descentMs: 2000,
      bottomPauseMs: 500,
      ascentMs: 1500,
      totalMs: 4000,
      notation: '2-1-2',
    },
    maxTorsoInclinationDeg: 25,
    maxAsymmetryDeg: 4,
    feedbackIssues: [],
    ...overrides,
  };
}

function makeInput(overrides: Partial<CoachingEvaluationInput> = {}): CoachingEvaluationInput {
  return {
    sessionId: 'sess-1',
    workoutStatus: 'active',
    timestampMs: 1000,
    squatSnapshot: { ...initialSquatSnapshot, state: 'standing' },
    trackingStatus: 'tracking',
    confidence: 0.9,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SquatLiveSnapshot> = {}): SquatLiveSnapshot {
  return {
    ...initialSquatSnapshot,
    state: 'standing',
    ...overrides,
  };
}

describe('Phase 3C.1 CoachingDecisionEngine — all 20 scenarios', () => {
  it('1. detects consecutive shallow squats without firing on a single shallow rep', () => {
    const engine = new CoachingDecisionEngine({ consecutiveShallowThreshold: 2 });

    // Rep 1 shallow -> should NOT fire shallow_depth yet
    const r1 = makeRep(1, { depth: 'Shallow', minKneeAngleDeg: 116 });
    const e1 = engine.evaluate(
      makeInput({
        timestampMs: 4000,
        squatSnapshot: makeSnapshot({
          state: 'rep_completed',
          validReps: 1,
          completedReps: [r1],
          currentDepth: 'Shallow',
        }),
      }),
    );
    expect(e1).toBeNull();

    // Rep 2 shallow -> consecutive shallow threshold reached
    const r2 = makeRep(2, { depth: 'Shallow', minKneeAngleDeg: 115 });
    const e2 = engine.evaluate(
      makeInput({
        timestampMs: 8000,
        squatSnapshot: makeSnapshot({
          state: 'rep_completed',
          validReps: 2,
          completedReps: [r2, r1],
          currentDepth: 'Shallow',
        }),
      }),
    );
    expect(e2?.type).toBe('shallow_depth');
    expect(e2?.measuredValue).toBe(2);
    expect(e2?.message.toLowerCase()).not.toContain('injury');
  });

  it('2. detects excessive torso inclination during active squat phase', () => {
    const engine = new CoachingDecisionEngine();
    const ev = engine.evaluate(
      makeInput({
        timestampMs: 2000,
        squatSnapshot: makeSnapshot({
          state: 'descending',
          torsoInclinationDeg: 48,
        }),
      }),
    );
    expect(ev?.type).toBe('excessive_torso_lean');
    expect(ev?.severity).toBe('warning');
    expect(ev?.measuredValue).toBe(48);
  });

  it('3. detects knee alignment deviations only when frontal metrics exist (ignores side profile)', () => {
    const engine = new CoachingDecisionEngine();

    // Side profile (all kneeAlignment fields null) -> must NOT invent alignment feedback
    const side = engine.evaluate(
      makeInput({
        timestampMs: 2000,
        squatSnapshot: makeSnapshot({ state: 'bottom', torsoInclinationDeg: 20 }),
        kneeAlignment: {
          space: 'world_3d',
          leftOffsetNorm: null,
          rightOffsetNorm: null,
          kneeToAnkleWidthRatio: null,
        },
      }),
    );
    expect(side).toBeNull();

    // Frontal valgus -> triggers knee_alignment
    const frontal = engine.evaluate(
      makeInput({
        timestampMs: 3000,
        squatSnapshot: makeSnapshot({ state: 'bottom', torsoInclinationDeg: 20 }),
        kneeAlignment: {
          space: 'world_3d',
          leftOffsetNorm: 0.2,
          rightOffsetNorm: 0.2,
          kneeToAnkleWidthRatio: 0.62,
        },
      }),
    );
    expect(frontal?.type).toBe('knee_alignment');
    expect(frontal?.severity).toBe('critical');
    expect(frontal?.measuredValue).toBe(0.62);
  });

  it('4. handles missing landmarks safely without fabricating measurements', () => {
    const engine = new CoachingDecisionEngine();
    const ev = engine.evaluate(
      makeInput({
        timestampMs: 2000,
        confidence: null,
        squatSnapshot: makeSnapshot({
          state: 'descending',
          leftKneeAngleDeg: null,
          rightKneeAngleDeg: null,
          torsoInclinationDeg: null,
        }),
        kneeAlignment: null,
      }),
    );
    expect(ev).toBeNull();
  });

  it('5. suppresses form corrections during unreliable tracking and avoids duplicate tracking alerts', () => {
    const engine = new CoachingDecisionEngine();

    // Tracking lost despite bad torso lean value -> only unstable_tracking fires
    const lost1 = engine.evaluate(
      makeInput({
        timestampMs: 2000,
        trackingStatus: 'tracking_lost',
        confidence: 0.2,
        squatSnapshot: makeSnapshot({
          state: 'descending',
          torsoInclinationDeg: 65,
          trackingPaused: true,
        }),
      }),
    );
    expect(lost1?.type).toBe('unstable_tracking');

    // Continuous tracking loss -> suppressed (no spam)
    const lost2 = engine.evaluate(
      makeInput({
        timestampMs: 3000,
        trackingStatus: 'tracking_lost',
        confidence: 0.2,
        squatSnapshot: makeSnapshot({ state: 'idle', trackingPaused: true }),
      }),
    );
    expect(lost2).toBeNull();

    // Recovery -> resumes normal evaluation
    const recovered = engine.evaluate(
      makeInput({
        timestampMs: 4000,
        trackingStatus: 'tracking',
        confidence: 0.9,
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 50 }),
      }),
    );
    expect(recovered?.type).toBe('excessive_torso_lean');
  });

  it('6. enforces cooldowns for repeated issues and allows re-trigger after cooldown', () => {
    const engine = new CoachingDecisionEngine({
      cooldownsMs: {
        ...new CoachingDecisionEngine().getConfig().cooldownsMs,
        excessive_torso_lean: 5000,
      },
    });

    const first = engine.evaluate(
      makeInput({
        timestampMs: 1000,
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 46 }),
      }),
    );
    expect(first?.type).toBe('excessive_torso_lean');

    // Inside cooldown with same severity -> suppressed
    const suppressed = engine.evaluate(
      makeInput({
        timestampMs: 3500,
        squatSnapshot: makeSnapshot({ state: 'bottom', torsoInclinationDeg: 47 }),
      }),
    );
    expect(suppressed).toBeNull();

    // After cooldown -> allowed again
    const afterCooldown = engine.evaluate(
      makeInput({
        timestampMs: 6500,
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 46 }),
      }),
    );
    expect(afterCooldown?.type).toBe('excessive_torso_lean');
  });

  it('7. allows severity escalation to bypass ordinary cooldown', () => {
    const engine = new CoachingDecisionEngine({
      torsoLeanThresholdDeg: 42,
      cooldownsMs: {
        ...new CoachingDecisionEngine().getConfig().cooldownsMs,
        excessive_torso_lean: 10_000,
      },
    });

    const warn = engine.evaluate(
      makeInput({
        timestampMs: 1000,
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 46 }),
      }),
    );
    expect(warn?.severity).toBe('warning');

    // Escalate to critical (> 42 + 12 = 54) within cooldown -> bypasses cooldown!
    const critical = engine.evaluate(
      makeInput({
        timestampMs: 2500,
        squatSnapshot: makeSnapshot({ state: 'bottom', torsoInclinationDeg: 58 }),
      }),
    );
    expect(critical?.type).toBe('excessive_torso_lean');
    expect(critical?.severity).toBe('critical');
  });

  it('8. generates positive reinforcement on clean valid reps', () => {
    const engine = new CoachingDecisionEngine();
    const rep1 = makeRep(1, { depth: 'Deep', minKneeAngleDeg: 80, feedbackIssues: [] });
    const ev = engine.evaluate(
      makeInput({
        timestampMs: 4000,
        squatSnapshot: makeSnapshot({
          state: 'rep_completed',
          validReps: 1,
          completedReps: [rep1],
        }),
      }),
    );
    expect(ev?.type).toBe('positive_reinforcement');
    expect(ev?.repNumber).toBe(1);
  });

  it('9. detects genuine rolling-window improvement across reps', () => {
    const engine = new CoachingDecisionEngine({
      repetitionWindow: 2,
      consecutiveShallowThreshold: 4, // prevent shallow streak overriding rep 2
      cooldownsMs: {
        ...new CoachingDecisionEngine().getConfig().cooldownsMs,
        positive_reinforcement: 0,
      },
    });

    // Previous 2 reps: shallow (~118°)
    const r1 = makeRep(1, { depth: 'Shallow', minKneeAngleDeg: 118 });
    const r2 = makeRep(2, { depth: 'Shallow', minKneeAngleDeg: 116 });
    // Recent 2 reps: deep (~84°)
    const r3 = makeRep(3, { depth: 'Deep', minKneeAngleDeg: 86 });
    const r4 = makeRep(4, { depth: 'Deep', minKneeAngleDeg: 82 });

    // Advance engine through rep 4 completion
    engine.evaluate(
      makeInput({
        timestampMs: 12000,
        squatSnapshot: makeSnapshot({ validReps: 3, completedReps: [r3, r2, r1] }),
      }),
    );
    const ev = engine.evaluate(
      makeInput({
        timestampMs: 16000,
        squatSnapshot: makeSnapshot({
          state: 'rep_completed',
          validReps: 4,
          completedReps: [r4, r3, r2, r1],
        }),
      }),
    );
    expect(ev?.type).toBe('positive_reinforcement');
    expect(ev?.measuredValue).toBe('depth');
    expect(engine.getStats().improvementsDetected).toBe(1);
  });

  it('10. detects performance deterioration and suggests recovery', () => {
    const engine = new CoachingDecisionEngine({
      repetitionWindow: 2,
      torsoLeanThresholdDeg: 40,
      deteriorationThreshold: { torsoLeanDeg: 6, asymmetryDeg: 5, incompleteRepsInWindow: 2 },
    });

    const r1 = makeRep(1, { maxTorsoInclinationDeg: 25 });
    const r2 = makeRep(2, { maxTorsoInclinationDeg: 26 });
    const r3 = makeRep(3, { maxTorsoInclinationDeg: 44 });
    const r4 = makeRep(4, { maxTorsoInclinationDeg: 48 });

    engine.evaluate(
      makeInput({
        timestampMs: 12000,
        squatSnapshot: makeSnapshot({ validReps: 3, completedReps: [r3, r2, r1] }),
      }),
    );

    const ev = engine.evaluate(
      makeInput({
        timestampMs: 16000,
        squatSnapshot: makeSnapshot({
          state: 'standing',
          validReps: 4,
          completedReps: [r4, r3, r2, r1],
        }),
      }),
    );
    expect(ev?.type).toBe('recovery_suggestion');
    expect(engine.getStats().deteriorationsDetected).toBe(1);
  });

  it('11 & 12. detects workout milestones and prevents duplicate milestone emissions', () => {
    const engine = new CoachingDecisionEngine({ milestones: [5, 10] });
    const reps5 = [makeRep(5), makeRep(4), makeRep(3), makeRep(2), makeRep(1)];

    // Rep 5 completes: clean rep reinforcement may fire first (P5), then milestone (P6) on next standing tick
    const onRep5 = engine.evaluate(
      makeInput({
        timestampMs: 20_000,
        squatSnapshot: makeSnapshot({ state: 'rep_completed', validReps: 5, completedReps: reps5 }),
      }),
    );
    const onNextTick = engine.evaluate(
      makeInput({
        timestampMs: 20_300,
        squatSnapshot: makeSnapshot({ state: 'standing', validReps: 5, completedReps: reps5 }),
      }),
    );
    expect([onRep5?.type, onNextTick?.type]).toContain('workout_milestone');
    expect(onNextTick?.measuredValue).toBe(5);

    // Next standing tick at 5 reps must NOT re-emit milestone 5
    const duplicateCheck = engine.evaluate(
      makeInput({
        timestampMs: 21_000,
        squatSnapshot: makeSnapshot({ state: 'standing', validReps: 5, completedReps: reps5 }),
      }),
    );
    expect(duplicateCheck).toBeNull();
    expect(engine.getStats().milestonesCount).toBe(1);
  });

  it('13 & 14. suppresses coaching when workout is paused or completed', () => {
    const engine = new CoachingDecisionEngine();

    const paused = engine.evaluate(
      makeInput({
        workoutStatus: 'paused',
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 60 }),
      }),
    );
    expect(paused).toBeNull();

    const completed = engine.evaluate(
      makeInput({
        workoutStatus: 'completed',
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 60 }),
      }),
    );
    expect(completed).toBeNull();
    expect(engine.getStats().totalEvents).toBe(0);
  });

  it('15. resets cooldowns, milestones, and stats cleanly when a new session starts', () => {
    const engine = new CoachingDecisionEngine({ milestones: [5] });
    const reps5 = [makeRep(5), makeRep(4), makeRep(3), makeRep(2), makeRep(1)];

    engine.evaluate(
      makeInput({
        sessionId: 'sess-A',
        timestampMs: 1000,
        squatSnapshot: makeSnapshot({ state: 'rep_completed', validReps: 5, completedReps: reps5 }),
      }),
    );
    engine.evaluate(
      makeInput({
        sessionId: 'sess-A',
        timestampMs: 1300,
        squatSnapshot: makeSnapshot({ state: 'standing', validReps: 5, completedReps: reps5 }),
      }),
    );
    expect(engine.getStats().milestonesCount).toBe(1);

    // New session ID resets milestone & stats automatically
    engine.evaluate(
      makeInput({
        sessionId: 'sess-B',
        timestampMs: 2000,
        squatSnapshot: makeSnapshot({ state: 'rep_completed', validReps: 5, completedReps: reps5 }),
      }),
    );
    const sessB = engine.evaluate(
      makeInput({
        sessionId: 'sess-B',
        timestampMs: 2300,
        squatSnapshot: makeSnapshot({ state: 'standing', validReps: 5, completedReps: reps5 }),
      }),
    );
    expect(sessB?.type).toBe('workout_milestone');
    expect(sessB?.sessionId).toBe('sess-B');
    expect(engine.getStats().milestonesCount).toBe(1);
  });

  it('15b. detects inconsistent tempo across rolling repetitions without prescribing unsafe speeds', () => {
    const engine = new CoachingDecisionEngine({
      repetitionWindow: 3,
      consecutiveShallowThreshold: 5,
    });
    const r1 = makeRep(1, {
      depth: 'Shallow',
      tempo: { descentMs: 800, bottomPauseMs: 0, ascentMs: 700, totalMs: 1500, notation: '1-0-1' },
    });
    const r2 = makeRep(2, {
      depth: 'Shallow',
      tempo: { descentMs: 4000, bottomPauseMs: 1000, ascentMs: 2500, totalMs: 7500, notation: '4-1-3' },
    });
    const r3 = makeRep(3, {
      depth: 'Shallow',
      tempo: { descentMs: 700, bottomPauseMs: 0, ascentMs: 600, totalMs: 1300, notation: '1-0-1' },
    });

    const ev = engine.evaluate(
      makeInput({
        timestampMs: 10_000,
        squatSnapshot: makeSnapshot({
          state: 'rep_completed',
          validReps: 3,
          completedReps: [r3, r2, r1],
        }),
      }),
    );
    expect(ev?.type).toBe('inconsistent_tempo');
    expect(ev?.category).toBe('tempo');
  });

  it('16. emits nothing when coaching is disabled', () => {
    const engine = new CoachingDecisionEngine({ enabled: false });
    const ev = engine.evaluate(
      makeInput({
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 60 }),
      }),
    );
    expect(ev).toBeNull();
  });

  it('17. enforces deterministic priority so form corrections beat encouragement/milestones', () => {
    const engine = new CoachingDecisionEngine({ milestones: [5] });
    const reps5 = [makeRep(5), makeRep(4), makeRep(3), makeRep(2), makeRep(1)];

    // Both milestone 5 AND excessive torso lean occur simultaneously -> Priority 2 torso lean wins!
    const ev = engine.evaluate(
      makeInput({
        timestampMs: 5000,
        squatSnapshot: makeSnapshot({
          state: 'descending',
          validReps: 5,
          completedReps: reps5,
          torsoInclinationDeg: 50,
        }),
      }),
    );
    expect(ev?.type).toBe('excessive_torso_lean');
    expect(ev?.priority).toBe(2);
  });

  it('18. never treats null measurements as zero in trends or event payloads', () => {
    const engine = new CoachingDecisionEngine({ repetitionWindow: 2 });
    const r1 = makeRep(1, { maxTorsoInclinationDeg: null, maxAsymmetryDeg: null });
    const r2 = makeRep(2, { maxTorsoInclinationDeg: null, maxAsymmetryDeg: null });
    const r3 = makeRep(3, { maxTorsoInclinationDeg: 35, maxAsymmetryDeg: null });
    const r4 = makeRep(4, { maxTorsoInclinationDeg: 36, maxAsymmetryDeg: null });

    engine.evaluate(
      makeInput({
        timestampMs: 1000,
        squatSnapshot: makeSnapshot({ validReps: 3, completedReps: [r3, r2, r1] }),
      }),
    );
    const ev = engine.evaluate(
      makeInput({
        timestampMs: 2000,
        squatSnapshot: makeSnapshot({ validReps: 4, completedReps: [r4, r3, r2, r1] }),
      }),
    );
    // Must NOT declare deterioration vs fake 0° baseline!
    expect(ev?.type).not.toBe('recovery_suggestion');
    expect(engine.getStats().deteriorationsDetected).toBe(0);
  });

  it('19. detects bilateral movement asymmetry only when both knee angles exist', () => {
    const engine = new CoachingDecisionEngine({ asymmetryThresholdDeg: 15 });

    // One side missing -> no asymmetry alert
    const unilateral = engine.evaluate(
      makeInput({
        timestampMs: 1000,
        squatSnapshot: makeSnapshot({
          state: 'bottom',
          leftKneeAngleDeg: 95,
          rightKneeAngleDeg: null,
        }),
      }),
    );
    expect(unilateral).toBeNull();

    // Both sides present with 22° diff -> triggers movement_asymmetry
    const bilateral = engine.evaluate(
      makeInput({
        timestampMs: 2000,
        squatSnapshot: makeSnapshot({
          state: 'bottom',
          leftKneeAngleDeg: 92,
          rightKneeAngleDeg: 114,
        }),
      }),
    );
    expect(bilateral?.type).toBe('movement_asymmetry');
    expect(bilateral?.measuredValue).toBe(22);
  });

  it('20. produces strictly deterministic output for identical input sequences', () => {
    const seq: CoachingEvaluationInput[] = [
      makeInput({
        timestampMs: 1000,
        squatSnapshot: makeSnapshot({ state: 'descending', torsoInclinationDeg: 47 }),
      }),
      makeInput({
        timestampMs: 4000,
        squatSnapshot: makeSnapshot({
          state: 'rep_completed',
          validReps: 1,
          completedReps: [makeRep(1, { depth: 'Deep', minKneeAngleDeg: 82 })],
        }),
      }),
      makeInput({
        timestampMs: 8000,
        squatSnapshot: makeSnapshot({
          state: 'standing',
          incompleteReps: 1,
          validReps: 1,
          completedReps: [makeRep(1)],
        }),
      }),
    ];

    const engineA = new CoachingDecisionEngine();
    const engineB = new CoachingDecisionEngine();

    const outA = seq.map((step) => engineA.evaluate(step));
    const outB = seq.map((step) => engineB.evaluate(step));

    expect(outA).toEqual(outB);
    expect(engineA.getStats()).toEqual(engineB.getStats());
  });
});
