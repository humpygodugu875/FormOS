import type {
  RecommendationAnalytics,
  StoredRecommendationRecord,
} from '../../../server/recommendationTypes';
import {
  InMemoryRecommendationStorageAdapter,
  defaultRecommendationStorage,
  transitionRecommendationLifecycle,
  type RecommendationStorageAdapter,
} from '../../services/recommendationStorage';
import type { WorkoutStorageAdapter } from '../../services/workoutStorage';
import {
  computePersonalRecord,
  defaultWorkoutStorage,
  persistCompletedSquatSession,
  type StoredWorkoutSession,
} from '../../services/workoutStorage';
import type { useAppStore } from '../../stores/appStore';
import { fetchRecommendationAnalytics } from '../profile/trainingProfileClient';
import { ConfirmationGate } from './confirmationGate';
import {
  validateToolCallArguments,
  type RegisteredToolName,
  type ToolArgsMap,
  type ToolExecutionResult,
} from './toolSchemas';
import {
  computeActiveSessionDurationMs,
  extractWorkoutContext,
} from './workoutContext';

export interface ActionExecutorDependencies {
  getState: () => ReturnType<typeof useAppStore.getState>;
  storage: WorkoutStorageAdapter;
  recommendationStorage?: RecommendationStorageAdapter;
  fetchAnalytics?: () => Promise<RecommendationAnalytics>;
  confirmationGate: ConfirmationGate;
  now?: () => number;
}

export interface ExecutionContextMeta {
  expectedSessionId?: string | null;
}

/**
 * Validated, narrowly scoped action execution layer for FORMOS tools.
 * Enforces Zod schemas, workout FSM transitions, application confirmations, and storage safety.
 */
export class ActionExecutor {
  private readonly getState: () => ReturnType<typeof useAppStore.getState>;
  private readonly storage: WorkoutStorageAdapter;
  private readonly recommendationStorage: RecommendationStorageAdapter;
  private readonly fetchAnalytics: () => Promise<RecommendationAnalytics>;
  private readonly confirmationGate: ConfirmationGate;
  private readonly now: () => number;

  constructor(deps: ActionExecutorDependencies) {
    this.getState = deps.getState;
    this.storage = deps.storage;
    this.recommendationStorage =
      deps.recommendationStorage ?? new InMemoryRecommendationStorageAdapter();
    this.fetchAnalytics =
      deps.fetchAnalytics ??
      (() =>
        fetchRecommendationAnalytics({
          recommendationStorage: this.recommendationStorage,
          workoutStorage: this.storage,
        }));
    this.confirmationGate = deps.confirmationGate;
    this.now = deps.now ?? (() => Date.now());
  }

  getConfirmationGate(): ConfirmationGate {
    return this.confirmationGate;
  }

  async executeAsync(
    toolName: string,
    rawArgs: unknown,
    meta: ExecutionContextMeta = {},
  ): Promise<ToolExecutionResult> {
    const validated = validateToolCallArguments(toolName, rawArgs);
    if (!validated.ok) {
      return validated.error;
    }
    if (validated.tool === 'get_recommendation_analytics') {
      return this.handleGetRecommendationAnalytics();
    }
    return this.execute(toolName, rawArgs, meta);
  }

  execute(
    toolName: string,
    rawArgs: unknown,
    meta: ExecutionContextMeta = {},
  ): ToolExecutionResult {
    const validated = validateToolCallArguments(toolName, rawArgs);
    if (!validated.ok) {
      return validated.error;
    }

    const nowMs = this.now();
    const state = this.getState();

    // Prevent stale tool requests from mutating a newer workout session.
    if (
      meta.expectedSessionId !== undefined &&
      meta.expectedSessionId !== state.workoutSessionId &&
      (validated.tool === 'pause_workout' ||
        validated.tool === 'resume_workout' ||
        validated.tool === 'end_workout')
    ) {
      return {
        success: false,
        tool: validated.tool,
        code: 'SESSION_MISMATCH',
        message: 'That action targeted an older workout session that is no longer active.',
      };
    }

    switch (validated.tool) {
      case 'start_workout':
        return this.handleStartWorkout(
          validated.args as ToolArgsMap['start_workout'],
          nowMs,
        );
      case 'pause_workout':
        return this.handlePauseWorkout(
          validated.args as ToolArgsMap['pause_workout'],
          nowMs,
        );
      case 'resume_workout':
        return this.handleResumeWorkout(
          validated.args as ToolArgsMap['resume_workout'],
          nowMs,
        );
      case 'end_workout':
        return this.handleEndWorkout(
          validated.args as ToolArgsMap['end_workout'],
          nowMs,
        );
      case 'get_workout_status':
        return this.handleGetWorkoutStatus(nowMs);
      case 'get_personal_records':
        return this.handleGetPersonalRecords(
          validated.args as ToolArgsMap['get_personal_records'],
        );
      case 'get_workout_history':
        return this.handleGetWorkoutHistory(
          validated.args as ToolArgsMap['get_workout_history'],
        );
      case 'save_workout_note':
        return this.handleSaveWorkoutNote(
          validated.args as ToolArgsMap['save_workout_note'],
        );
      case 'get_latest_workout_recommendation':
        return this.handleGetLatestRecommendation();
      case 'explain_workout_recommendation':
        return this.handleExplainRecommendation(
          validated.args as ToolArgsMap['explain_workout_recommendation'],
        );
      case 'get_recommendation_analytics':
        return {
          success: false,
          tool: 'get_recommendation_analytics',
          code: 'ANALYTICS_UNAVAILABLE',
          message:
            'Recommendation analytics must be retrieved asynchronously from the analytics API.',
        };
      case 'approve_workout_recommendation':
        return this.handleResolveRecommendation(
          'approve_workout_recommendation',
          'approved',
          validated.args as ToolArgsMap['approve_workout_recommendation'],
          nowMs,
        );
      case 'dismiss_workout_recommendation':
        return this.handleResolveRecommendation(
          'dismiss_workout_recommendation',
          'dismissed',
          validated.args as ToolArgsMap['dismiss_workout_recommendation'],
          nowMs,
        );
    }
  }

  private syncConfirmationToStore(nowMs: number): void {
    const state = this.getState();
    const pending = this.confirmationGate.getPending(nowMs);
    if (!pending) {
      state.setPendingConfirmation(null);
      return;
    }
    state.setPendingConfirmation({
      id: pending.id,
      toolName: pending.toolName,
      summary: pending.summary,
      expiresAtMs: pending.expiresAtMs,
    });
  }

  private handleStartWorkout(
    args: ToolArgsMap['start_workout'],
    nowMs: number,
  ): ToolExecutionResult {
    const state = this.getState();

    if (state.workout.status === 'active') {
      return {
        success: false,
        tool: 'start_workout',
        code: 'WORKOUT_ALREADY_ACTIVE',
        message: 'A squat workout is already active. Pause or end it before starting a new one.',
      };
    }

    if (state.workout.status === 'paused') {
      return {
        success: false,
        tool: 'start_workout',
        code: 'WORKOUT_ALREADY_ACTIVE',
        message:
          'A paused squat workout is already in progress. Resume or end it instead of overwriting it.',
      };
    }

    if (state.cameraStatus !== 'active' || state.poseEngine.modelStatus === 'error') {
      return {
        success: false,
        tool: 'start_workout',
        code: 'TRACKING_UNAVAILABLE',
        message:
          'Cannot start squat workout because the webcam and pose tracking system are not active. Ask the user to start the camera first.',
      };
    }

    const auth = this.confirmationGate.authorizeExecution('start_workout', args, nowMs);
    this.syncConfirmationToStore(nowMs);
    if (!auth.ok) {
      return {
        success: false,
        tool: 'start_workout',
        code: auth.code,
        message: auth.message,
        details: auth.pending ? { confirmation_id: auth.pending.id } : undefined,
      };
    }

    const sessionId = state.startWorkoutSession(nowMs);
    return {
      success: true,
      tool: 'start_workout',
      message: 'Your squat workout has started.',
      data: {
        session_id: sessionId,
        workout_type: args.workout_type,
        status: 'active',
      },
    };
  }

  private handlePauseWorkout(
    args: ToolArgsMap['pause_workout'],
    nowMs: number,
  ): ToolExecutionResult {
    const state = this.getState();

    if (state.workout.status === 'paused') {
      return {
        success: false,
        tool: 'pause_workout',
        code: 'WORKOUT_ALREADY_PAUSED',
        message: 'The workout is already paused.',
      };
    }

    if (state.workout.status === 'idle' || !state.workoutSessionId) {
      return {
        success: false,
        tool: 'pause_workout',
        code: 'WORKOUT_NOT_FOUND',
        message: 'There is no active workout to pause.',
      };
    }

    if (state.workout.status !== 'active') {
      return {
        success: false,
        tool: 'pause_workout',
        code: 'WORKOUT_NOT_ACTIVE',
        message: `Cannot pause workout while status is "${state.workout.status}".`,
      };
    }

    const ok = state.pauseWorkoutSession(nowMs, args.reason);
    if (!ok) {
      return {
        success: false,
        tool: 'pause_workout',
        code: 'TOOL_EXECUTION_FAILED',
        message: 'Unable to pause the workout.',
      };
    }

    const updated = this.getState();
    return {
      success: true,
      tool: 'pause_workout',
      message: 'Workout paused. Your repetition count has been preserved.',
      data: {
        session_id: updated.workoutSessionId,
        status: 'paused',
        valid_reps: updated.squatSnapshot.validReps,
        reason: updated.pauseReason,
      },
    };
  }

  private handleResumeWorkout(
    args: ToolArgsMap['resume_workout'],
    nowMs: number,
  ): ToolExecutionResult {
    const state = this.getState();

    if (state.workout.status === 'idle' || !state.workoutSessionId) {
      return {
        success: false,
        tool: 'resume_workout',
        code: 'WORKOUT_NOT_FOUND',
        message: 'There is no workout to resume.',
      };
    }

    if (state.workout.status !== 'paused') {
      return {
        success: false,
        tool: 'resume_workout',
        code: 'WORKOUT_NOT_PAUSED',
        message: `Cannot resume because the workout is "${state.workout.status}", not paused.`,
      };
    }

    const auth = this.confirmationGate.authorizeExecution('resume_workout', args, nowMs);
    this.syncConfirmationToStore(nowMs);
    if (!auth.ok) {
      return {
        success: false,
        tool: 'resume_workout',
        code: auth.code,
        message: auth.message,
        details: auth.pending ? { confirmation_id: auth.pending.id } : undefined,
      };
    }

    const ok = state.resumeWorkoutSession(nowMs);
    if (!ok) {
      return {
        success: false,
        tool: 'resume_workout',
        code: 'TOOL_EXECUTION_FAILED',
        message: 'Unable to resume the workout.',
      };
    }

    const updated = this.getState();
    return {
      success: true,
      tool: 'resume_workout',
      message: 'Workout resumed.',
      data: {
        session_id: updated.workoutSessionId,
        status: 'active',
        valid_reps: updated.squatSnapshot.validReps,
      },
    };
  }

  private handleEndWorkout(
    args: ToolArgsMap['end_workout'],
    nowMs: number,
  ): ToolExecutionResult {
    const state = this.getState();

    if (state.workout.status === 'idle' || !state.workoutSessionId) {
      return {
        success: false,
        tool: 'end_workout',
        code: 'WORKOUT_NOT_FOUND',
        message: 'There is no active or paused workout to end.',
      };
    }

    if (state.workout.status !== 'active' && state.workout.status !== 'paused') {
      return {
        success: false,
        tool: 'end_workout',
        code: 'WORKOUT_NOT_ACTIVE',
        message: 'This workout has already been completed.',
      };
    }

    const auth = this.confirmationGate.authorizeExecution('end_workout', args, nowMs);
    this.syncConfirmationToStore(nowMs);
    if (!auth.ok) {
      return {
        success: false,
        tool: 'end_workout',
        code: auth.code,
        message: auth.message,
        details: auth.pending ? { confirmation_id: auth.pending.id } : undefined,
      };
    }

    const sessionId = state.workoutSessionId;
    state.endSquatSession(nowMs);

    const completedState = this.getState();
    const activeDurationMs =
      computeActiveSessionDurationMs(completedState, nowMs) ?? 0;

    const persisted = persistCompletedSquatSession(
      this.storage,
      {
        sessionId,
        squatSnapshot: completedState.squatSnapshot,
        activeDurationMs,
        notes: completedState.currentSessionNotes,
        lastSavedSessionId: completedState.lastSavedSessionId,
        nowMs,
      },
      (savedId) => completedState.markSessionSaved(savedId),
    );

    if (!persisted.ok) {
      return {
        success: false,
        tool: 'end_workout',
        code: 'PERSISTENCE_FAILED',
        message: persisted.message,
        details: {
          session_id: sessionId,
          persisted: false,
          summary: persisted.summary,
        },
      };
    }

    return {
      success: true,
      tool: 'end_workout',
      message: `Workout completed and saved with ${persisted.summary.validRepetitions} valid repetitions.`,
      data: {
        session_id: sessionId,
        status: 'completed',
        persisted: true,
        session: persisted.session,
        summary: persisted.summary,
      },
    };
  }

  private handleGetWorkoutStatus(nowMs: number): ToolExecutionResult {
    const state = this.getState();
    const ctx = extractWorkoutContext(state, nowMs);

    return {
      success: true,
      tool: 'get_workout_status',
      message: `Workout status is ${ctx.sessionStatus} (${ctx.validReps} valid reps).`,
      data: {
        workout_status: state.workout.status,
        session_status: ctx.sessionStatus,
        workout_type: state.workout.exerciseId === 'bodyweight_squat' ? 'squat' : state.workout.exerciseId,
        exercise_name: ctx.exerciseName,
        session_id: ctx.sessionId,
        valid_reps: ctx.validReps,
        incomplete_reps: ctx.incompleteReps,
        duration_sec: ctx.sessionDurationSec,
        tracking_status: ctx.trackingStatus,
        squat_state: ctx.squatState,
        current_form_feedback: ctx.latestFormFeedback,
        latest_metrics: {
          left_knee_angle_deg:
            state.squatSnapshot.leftKneeAngleDeg !== null
              ? Number(state.squatSnapshot.leftKneeAngleDeg.toFixed(1))
              : null,
          right_knee_angle_deg:
            state.squatSnapshot.rightKneeAngleDeg !== null
              ? Number(state.squatSnapshot.rightKneeAngleDeg.toFixed(1))
              : null,
          torso_inclination_deg:
            state.squatSnapshot.torsoInclinationDeg !== null
              ? Number(state.squatSnapshot.torsoInclinationDeg.toFixed(1))
              : null,
          current_depth: ctx.currentDepth,
          latest_tempo: ctx.latestTempo,
        },
      },
    };
  }

  private handleGetPersonalRecords(
    args: ToolArgsMap['get_personal_records'],
  ): ToolExecutionResult {
    const sessions = this.storage.loadSessions();
    const record = computePersonalRecord(sessions, args.metric);

    return {
      success: true,
      tool: 'get_personal_records',
      message: record.details,
      data: { ...record },
    };
  }

  private handleGetWorkoutHistory(
    args: ToolArgsMap['get_workout_history'],
  ): ToolExecutionResult {
    const sessions = this.storage.loadSessions().slice(0, args.limit);
    return {
      success: true,
      tool: 'get_workout_history',
      message:
        sessions.length === 0
          ? 'No completed workout sessions have been saved yet.'
          : `Retrieved ${sessions.length} saved workout session(s).`,
      data: {
        count: sessions.length,
        sessions,
      },
    };
  }

  private handleSaveWorkoutNote(
    args: ToolArgsMap['save_workout_note'],
  ): ToolExecutionResult {
    const state = this.getState();
    const targetId = args.session_id ?? state.workoutSessionId;

    if (!targetId) {
      return {
        success: false,
        tool: 'save_workout_note',
        code: 'WORKOUT_NOT_FOUND',
        message: 'No active or specified workout session found to attach this note to.',
      };
    }

    const storedSessions = this.storage.loadSessions();
    const isSavedInStorage = storedSessions.some((s) => s.id === targetId);
    const isCurrentInMemory = state.workoutSessionId === targetId;

    if (!isSavedInStorage && !isCurrentInMemory) {
      return {
        success: false,
        tool: 'save_workout_note',
        code: args.session_id ? 'SESSION_MISMATCH' : 'WORKOUT_NOT_FOUND',
        message: `Workout session "${targetId}" could not be found.`,
      };
    }

    let updatedStoredSession: StoredWorkoutSession | null = null;
    if (isSavedInStorage) {
      try {
        updatedStoredSession = this.storage.appendSessionNote(targetId, args.note);
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Storage write error';
        return {
          success: false,
          tool: 'save_workout_note',
          code: 'PERSISTENCE_FAILED',
          message: `Failed to save note to storage: ${reason}`,
        };
      }
    }

    if (isCurrentInMemory) {
      state.attachCurrentSessionNote(args.note);
    }

    const notes = updatedStoredSession
      ? updatedStoredSession.notes
      : this.getState().currentSessionNotes;

    return {
      success: true,
      tool: 'save_workout_note',
      message: 'Workout note saved.',
      data: {
        session_id: targetId,
        note: args.note,
        total_notes: notes.length,
        persisted: isSavedInStorage,
      },
    };
  }

  private selectTargetRecommendation(
    recommendationId?: string,
  ): { target: StoredRecommendationRecord | null; hasAnyRecords: boolean } {
    const records = this.recommendationStorage.loadRecords();
    if (records.length === 0) {
      return { target: null, hasAnyRecords: false };
    }
    if (recommendationId) {
      return {
        target: records.find((r) => r.recommendationId === recommendationId) ?? null,
        hasAnyRecords: true,
      };
    }
    const latestPending = records.find((r) => r.recommendationStatus === 'pending_approval');
    return {
      target: latestPending ?? records[0] ?? null,
      hasAnyRecords: true,
    };
  }

  private formatSafeRecommendationSummary(rec: StoredRecommendationRecord) {
    return {
      recommendation_id: rec.recommendationId,
      status: rec.recommendationStatus,
      category: rec.recommendationCategory,
      suggested_rep_target: rec.suggestedRepTarget,
      previous_rep_target: rec.previousRepTarget,
      confidence: rec.confidence,
      data_completeness: rec.dataCompleteness,
      analyzed_session_count: rec.analyzedSessionCount,
      generated_at_iso: rec.generatedAtIso,
      resolved_at_iso: rec.resolvedAtIso,
      resolution_source: rec.resolutionSource,
      requires_user_approval: rec.requiresUserApproval,
    };
  }

  private handleGetLatestRecommendation(): ToolExecutionResult {
    const { target } = this.selectTargetRecommendation();
    if (!target) {
      return {
        success: true,
        tool: 'get_latest_workout_recommendation',
        message: 'No workout target recommendations have been generated yet.',
        data: {
          has_recommendation: false,
          has_pending_recommendation: false,
          current_target_reps: this.getState().workout.targetReps,
          recommendation: null,
        },
      };
    }

    const isPending = target.recommendationStatus === 'pending_approval';
    return {
      success: true,
      tool: 'get_latest_workout_recommendation',
      message: isPending
        ? `Pending ${target.recommendationCategory} recommendation: ${target.suggestedRepTarget} reps (confidence: ${target.confidence}).`
        : `No pending recommendation right now; latest recommendation was ${target.recommendationStatus} (${target.suggestedRepTarget} reps).`,
      data: {
        has_recommendation: true,
        has_pending_recommendation: isPending,
        current_target_reps: this.getState().workout.targetReps,
        recommendation: this.formatSafeRecommendationSummary(target),
      },
    };
  }

  private handleExplainRecommendation(
    args: ToolArgsMap['explain_workout_recommendation'],
  ): ToolExecutionResult {
    const { target, hasAnyRecords } = this.selectTargetRecommendation(args.recommendation_id);
    if (!target) {
      if (args.recommendation_id) {
        return {
          success: false,
          tool: 'explain_workout_recommendation',
          code: 'RECOMMENDATION_NOT_FOUND',
          message: `Recommendation "${args.recommendation_id}" was not found.`,
        };
      }
      return {
        success: true,
        tool: 'explain_workout_recommendation',
        message: hasAnyRecords
          ? 'No matching recommendation record was found.'
          : 'No recommendations have been generated yet to explain.',
        data: {
          has_recommendation: false,
          explanation: null,
        },
      };
    }

    return {
      success: true,
      tool: 'explain_workout_recommendation',
      message: target.rationale,
      data: {
        has_recommendation: true,
        ...this.formatSafeRecommendationSummary(target),
        rationale: target.rationale,
        supporting_evidence: target.supportingEvidence,
        warnings: target.warnings,
      },
    };
  }

  private async handleGetRecommendationAnalytics(): Promise<ToolExecutionResult> {
    try {
      const analytics = await this.fetchAnalytics();
      return {
        success: true,
        tool: 'get_recommendation_analytics',
        message: analytics.summary,
        data: {
          total_recorded: analytics.totalRecorded,
          approved_count: analytics.approvedCount,
          dismissed_count: analytics.dismissedCount,
          pending_count: analytics.pendingCount,
          superseded_count: analytics.supersededCount,
          resolved_count: analytics.resolvedCount,
          acceptance_rate: analytics.acceptanceRate,
          dismissal_rate: analytics.dismissalRate,
          most_frequent_category: analytics.mostFrequentCategory,
          recent_history: analytics.history.slice(0, 5),
          effectiveness: analytics.effectiveness,
          summary: analytics.summary,
        },
      };
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : 'Unable to reach recommendation analytics API.';
      return {
        success: false,
        tool: 'get_recommendation_analytics',
        code: 'ANALYTICS_UNAVAILABLE',
        message: `Recommendation analytics could not be loaded: ${reason}`,
      };
    }
  }

  private handleResolveRecommendation(
    toolName: 'approve_workout_recommendation' | 'dismiss_workout_recommendation',
    nextStatus: 'approved' | 'dismissed',
    args:
      | ToolArgsMap['approve_workout_recommendation']
      | ToolArgsMap['dismiss_workout_recommendation'],
    nowMs: number,
  ): ToolExecutionResult {
    const records = this.recommendationStorage.loadRecords();
    const target = records.find((r) => r.recommendationId === args.recommendation_id);

    if (!target) {
      return {
        success: false,
        tool: toolName,
        code: 'RECOMMENDATION_NOT_FOUND',
        message: `Recommendation "${args.recommendation_id}" was not found.`,
      };
    }

    if (target.recommendationStatus === 'superseded') {
      return {
        success: false,
        tool: toolName,
        code: 'RECOMMENDATION_SUPERSEDED',
        message: `Recommendation "${args.recommendation_id}" has been superseded and can no longer be ${nextStatus}.`,
      };
    }

    if (target.recommendationStatus !== 'pending_approval') {
      return {
        success: false,
        tool: toolName,
        code: 'RECOMMENDATION_ALREADY_RESOLVED',
        message: `Recommendation "${args.recommendation_id}" was already ${target.recommendationStatus}.`,
      };
    }

    const state = this.getState();
    if (nextStatus === 'approved' && state.workout.status === 'active') {
      return {
        success: false,
        tool: toolName,
        code: 'WORKOUT_ACTIVE_TARGET_LOCKED',
        message:
          'Cannot update workout target repetitions while a workout is actively running. Pause or finish the current workout first.',
      };
    }

    const auth = this.confirmationGate.authorizeExecution(toolName, args, nowMs);
    this.syncConfirmationToStore(nowMs);
    if (!auth.ok) {
      return {
        success: false,
        tool: toolName,
        code: auth.code,
        message: auth.message,
        details: auth.pending ? { confirmation_id: auth.pending.id } : undefined,
      };
    }

    if (
      nextStatus === 'approved' &&
      (target.suggestedRepTarget < 1 || target.suggestedRepTarget > 50)
    ) {
      return {
        success: false,
        tool: toolName,
        code: 'INVALID_ARGUMENTS',
        message: `Suggested target (${target.suggestedRepTarget}) is outside allowed bounds.`,
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    const transition = transitionRecommendationLifecycle(
      this.recommendationStorage,
      args.recommendation_id,
      nextStatus,
      'voice',
      nowIso,
    );

    if (!transition.ok) {
      return {
        success: false,
        tool: toolName,
        code:
          transition.code === 'STORAGE_ERROR'
            ? 'PERSISTENCE_FAILED'
            : transition.code === 'INVALID_STATE'
              ? 'RECOMMENDATION_ALREADY_RESOLVED'
              : 'RECOMMENDATION_NOT_FOUND',
        message: transition.error,
      };
    }

    if (nextStatus === 'approved') {
      const applied = state.applyApprovedWorkoutTarget(target);
      if (!applied) {
        return {
          success: false,
          tool: toolName,
          code: 'TOOL_EXECUTION_FAILED',
          message: 'Failed to apply approved target repetitions to workout state.',
        };
      }
      return {
        success: true,
        tool: toolName,
        message: `Recommendation approved. Your squat target is now ${transition.record.suggestedRepTarget} repetitions.`,
        data: {
          ...this.formatSafeRecommendationSummary(transition.record),
          current_target_reps: this.getState().workout.targetReps,
        },
      };
    }

    state.bumpRecommendationRevision();
    return {
      success: true,
      tool: toolName,
      message: `Recommendation dismissed. Your squat target stays at ${this.getState().workout.targetReps} repetitions.`,
      data: {
        ...this.formatSafeRecommendationSummary(transition.record),
        current_target_reps: this.getState().workout.targetReps,
      },
    };
  }
}

export function createDefaultActionExecutor(
  getState: () => ReturnType<typeof useAppStore.getState>,
): ActionExecutor {
  return new ActionExecutor({
    getState,
    storage: defaultWorkoutStorage,
    recommendationStorage: defaultRecommendationStorage,
    confirmationGate: new ConfirmationGate(),
  });
}

export type { RegisteredToolName };
