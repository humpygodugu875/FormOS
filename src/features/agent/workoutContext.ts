import { computeSquatSessionSummary } from '../../engines/squatAnalysis';
import type {
  FormIssueCode,
  SquatDepthClass,
  SquatEngineState,
  SquatLiveSnapshot,
} from '../../engines/squatTypes';
import type { WorkoutState } from '../../types/contracts';
import type { CameraStatus } from '../camera/cameraLifecycle';
import type { PoseTelemetrySnapshot, TrackingStatus } from '../pose/poseMetrics';

export type WorkoutSessionStatus = 'idle' | 'active' | 'paused' | 'completed';

export interface WorkoutContextFormFeedback {
  readonly code: FormIssueCode;
  readonly issue: string;
  readonly measurement: string;
  readonly severity: 'info' | 'warning' | 'error';
  readonly correction: string;
}

export interface WorkoutContextSummary {
  readonly totalRepetitions: number;
  readonly validRepetitions: number;
  readonly incompleteRepetitions: number;
  readonly averageTempoNotation: string | null;
  readonly averageRepDurationSec: number | null;
  readonly averageDepth: SquatDepthClass | null;
  readonly sessionDurationSec: number;
  readonly feedbackFrequency: Readonly<Record<FormIssueCode, number>>;
}

export interface WorkoutContext {
  readonly sessionId: string | null;
  readonly sessionStatus: WorkoutSessionStatus;
  readonly exerciseName: string;
  readonly validReps: number;
  readonly incompleteReps: number;
  readonly squatState: SquatEngineState;
  readonly currentDepth: SquatDepthClass | null;
  readonly averageDepth: SquatDepthClass | null;
  readonly latestTempo: string | null;
  readonly averageTempo: string | null;
  readonly latestFormFeedback: WorkoutContextFormFeedback | null;
  readonly trackingStatus: TrackingStatus | 'camera_disconnected';
  readonly cameraStatus: CameraStatus;
  readonly trackingPaused: boolean;
  readonly sessionDurationSec: number | null;
  readonly sessionSummary: WorkoutContextSummary | null;
  readonly updatedAtIso: string;
}

export interface WorkoutStoreSource {
  workout: Pick<WorkoutState, 'exerciseId'> & { status?: WorkoutState['status'] };
  cameraStatus: CameraStatus;
  poseTelemetry: Pick<PoseTelemetrySnapshot, 'trackingStatus'>;
  squatSnapshot: SquatLiveSnapshot;
  workoutSessionId?: string | null;
  squatSessionStartedAtMs: number | null;
  squatSessionEndedAtMs: number | null;
  squatSessionEpoch: number;
  pausedAtMs?: number | null;
  pausedAccumulatedMs?: number;
}

const EXERCISE_DISPLAY_NAMES: Record<string, string> = {
  bodyweight_squat: 'Bodyweight Squat',
};

export function formatExerciseName(exerciseId: string): string {
  return EXERCISE_DISPLAY_NAMES[exerciseId] ?? exerciseId;
}

/**
 * Computes active workout duration excluding paused intervals.
 */
export function computeActiveSessionDurationMs(
  source: Pick<
    WorkoutStoreSource,
    'squatSessionStartedAtMs' | 'squatSessionEndedAtMs' | 'pausedAtMs' | 'pausedAccumulatedMs'
  >,
  nowMs = Date.now(),
): number | null {
  const { squatSessionStartedAtMs, squatSessionEndedAtMs, pausedAtMs, pausedAccumulatedMs = 0 } =
    source;
  if (squatSessionStartedAtMs === null) {
    return null;
  }
  const endRef = squatSessionEndedAtMs ?? pausedAtMs ?? nowMs;
  return Math.max(0, endRef - squatSessionStartedAtMs - pausedAccumulatedMs);
}

/**
 * Extracts a read-only, strongly typed WorkoutContext from authoritative store state.
 * Never fabricates missing metrics; uses explicit null or disconnected states instead.
 */
export function extractWorkoutContext(
  source: WorkoutStoreSource,
  nowMs = Date.now(),
): WorkoutContext {
  const {
    workout,
    cameraStatus,
    poseTelemetry,
    squatSnapshot,
    workoutSessionId,
    squatSessionStartedAtMs,
    squatSessionEndedAtMs,
    squatSessionEpoch,
  } = source;

  const hasSession = squatSessionStartedAtMs !== null;
  const sessionStatus: WorkoutSessionStatus = !hasSession
    ? 'idle'
    : squatSessionEndedAtMs !== null || workout.status === 'completed'
      ? 'completed'
      : workout.status === 'paused'
        ? 'paused'
        : 'active';

  const sessionId = hasSession
    ? workoutSessionId ?? `session-${squatSessionStartedAtMs}-${squatSessionEpoch}`
    : null;

  const sessionDurationMs = computeActiveSessionDurationMs(source, nowMs);

  const sessionDurationSec =
    sessionDurationMs !== null ? Number((sessionDurationMs / 1000).toFixed(1)) : null;

  const summary =
    hasSession && sessionDurationMs !== null
      ? computeSquatSessionSummary(squatSnapshot, sessionDurationMs)
      : null;

  const rawFeedback =
    squatSnapshot.liveFeedback[0] ?? squatSnapshot.feedbackHistory[0] ?? null;

  const latestFormFeedback: WorkoutContextFormFeedback | null = rawFeedback
    ? {
        code: rawFeedback.code,
        issue: rawFeedback.issue,
        measurement: rawFeedback.measurement,
        severity: rawFeedback.severity,
        correction: rawFeedback.correction,
      }
    : null;

  const trackingStatus: TrackingStatus | 'camera_disconnected' =
    cameraStatus !== 'active' ? 'camera_disconnected' : poseTelemetry.trackingStatus;

  return {
    sessionId,
    sessionStatus,
    exerciseName: formatExerciseName(workout.exerciseId),
    validReps: squatSnapshot.validReps,
    incompleteReps: squatSnapshot.incompleteReps,
    squatState: squatSnapshot.state,
    currentDepth: squatSnapshot.currentDepth,
    averageDepth: summary?.averageDepth ?? null,
    latestTempo: squatSnapshot.latestTempo?.notation ?? null,
    averageTempo: summary?.averageTempoNotation ?? null,
    latestFormFeedback,
    trackingStatus,
    cameraStatus,
    trackingPaused: squatSnapshot.trackingPaused || sessionStatus === 'paused',
    sessionDurationSec,
    sessionSummary: summary,
    updatedAtIso: new Date(nowMs).toISOString(),
  };
}

/**
 * Produces a stable deduplication key across meaningful workout context fields.
 */
export function computeWorkoutContextSignature(ctx: WorkoutContext): string {
  const durationBucket =
    ctx.sessionDurationSec !== null ? Math.floor(ctx.sessionDurationSec / 5) : null;

  return JSON.stringify({
    sessionId: ctx.sessionId,
    sessionStatus: ctx.sessionStatus,
    exerciseName: ctx.exerciseName,
    validReps: ctx.validReps,
    incompleteReps: ctx.incompleteReps,
    squatState: ctx.squatState,
    currentDepth: ctx.currentDepth,
    averageDepth: ctx.averageDepth,
    latestTempo: ctx.latestTempo,
    averageTempo: ctx.averageTempo,
    latestFeedbackCode: ctx.latestFormFeedback?.code ?? null,
    latestFeedbackMeasurement: ctx.latestFormFeedback?.measurement ?? null,
    trackingStatus: ctx.trackingStatus,
    cameraStatus: ctx.cameraStatus,
    trackingPaused: ctx.trackingPaused,
    durationBucket,
  });
}
