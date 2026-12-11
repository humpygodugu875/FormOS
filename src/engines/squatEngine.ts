import type { PoseFrame } from '../types/contracts';
import { computePoseJointMetrics, type LandmarkSpace } from './poseGeometry';
import {
  classifySquatDepth,
  evaluateFrameFormIssues,
  formatRepTempo,
} from './squatAnalysis';
import {
  DEFAULT_SQUAT_CONFIG,
  type CompletedSquatRep,
  type FormFeedbackEvent,
  type FormIssueCode,
  type RepTempo,
  type SquatConfig,
  type SquatDepthClass,
  type SquatEngineState,
  type SquatLiveSnapshot,
} from './squatTypes';

function ema(prev: number | null, next: number | null, alpha: number): number | null {
  if (next === null || !Number.isFinite(next)) {
    return prev;
  }
  if (prev === null || !Number.isFinite(prev)) {
    return next;
  }
  return alpha * next + (1 - alpha) * prev;
}

/**
 * Deterministic finite-state machine for real-time squat analysis, depth classification,
 * tempo timing, and explainable form feedback.
 */
export class SquatEngine {
  private readonly config: SquatConfig;

  private state: SquatEngineState = 'idle';
  private landmarkSpace: LandmarkSpace | null = null;

  private validReps = 0;
  private incompleteReps = 0;
  private completedReps: CompletedSquatRep[] = [];
  private feedbackHistory: FormFeedbackEvent[] = [];
  private liveFeedback: FormFeedbackEvent[] = [];

  private smoothedLeftKnee: number | null = null;
  private smoothedRightKnee: number | null = null;
  private smoothedKnee: number | null = null;
  private smoothedLeftHip: number | null = null;
  private smoothedRightHip: number | null = null;
  private smoothedTorsoLean: number | null = null;

  private baselineHipSamples: number[] = [];
  private baselineHipImageY: number | null = null;
  private standingFrames = 0;

  // Active rep accumulators
  private descentStartedAtMs: number | null = null;
  private bottomEnteredAtMs: number | null = null;
  private ascentStartedAtMs: number | null = null;
  private minKneeAngleInRep: number | null = null;
  private maxHipDropInRep: number | null = null;
  private maxTorsoInRep: number | null = null;
  private maxAsymmetryInRep: number | null = null;
  private activeRepIssues = new Set<FormIssueCode>();
  private currentDepth: SquatDepthClass | null = null;
  private latestTempo: RepTempo | null = null;

  private lastCompletedRepAtMs: number | null = null;
  private trackingLostSinceMs: number | null = null;
  private lastTrackingPausedDeltaMs = 0;
  private trackingPaused = false;
  private lastFrameTimestampMs: number | null = null;
  private feedbackCounter = 0;
  private lastIssueEmittedAt = new Map<FormIssueCode, number>();

  constructor(config: Partial<SquatConfig> = {}) {
    this.config = { ...DEFAULT_SQUAT_CONFIG, ...config };
  }

  reset(): SquatLiveSnapshot {
    this.state = 'idle';
    this.landmarkSpace = null;
    this.validReps = 0;
    this.incompleteReps = 0;
    this.completedReps = [];
    this.feedbackHistory = [];
    this.liveFeedback = [];
    this.clearTrackingBuffers();
    this.latestTempo = null;
    this.lastCompletedRepAtMs = null;
    this.lastIssueEmittedAt.clear();
    return this.getSnapshot();
  }

  /**
   * Transitions active tracking safely back to idle when the camera stops while
   * preserving completed reps and feedback history for the session summary.
   */
  stopTracking(): SquatLiveSnapshot {
    this.state = 'idle';
    this.clearTrackingBuffers();
    return this.getSnapshot();
  }

  private clearTrackingBuffers(): void {
    this.smoothedLeftKnee = null;
    this.smoothedRightKnee = null;
    this.smoothedKnee = null;
    this.smoothedLeftHip = null;
    this.smoothedRightHip = null;
    this.smoothedTorsoLean = null;
    this.baselineHipSamples = [];
    this.baselineHipImageY = null;
    this.standingFrames = 0;
    this.trackingLostSinceMs = null;
    this.lastTrackingPausedDeltaMs = 0;
    this.trackingPaused = false;
    this.lastFrameTimestampMs = null;
    this.clearActiveRep();
  }

  private clearActiveRep(): void {
    this.descentStartedAtMs = null;
    this.bottomEnteredAtMs = null;
    this.ascentStartedAtMs = null;
    this.minKneeAngleInRep = null;
    this.maxHipDropInRep = null;
    this.maxTorsoInRep = null;
    this.maxAsymmetryInRep = null;
    this.activeRepIssues.clear();
    this.currentDepth = null;
  }

  private emitFeedback(
    event: Omit<FormFeedbackEvent, 'id' | 'repNumber'>,
    repNumber?: number,
  ): void {
    const lastAt = this.lastIssueEmittedAt.get(event.code);
    if (lastAt !== undefined && event.timestampMs - lastAt < this.config.feedbackCooldownMs) {
      return;
    }
    this.lastIssueEmittedAt.set(event.code, event.timestampMs);

    const fullEvent: FormFeedbackEvent = {
      ...event,
      id: `fb-${++this.feedbackCounter}`,
      repNumber,
    };

    this.feedbackHistory = [fullEvent, ...this.feedbackHistory].slice(0, 100);
    // Keep up to 4 recent live feedback items active in UI.
    this.liveFeedback = [fullEvent, ...this.liveFeedback.filter((f) => f.code !== event.code)].slice(0, 4);
  }

  private shiftActiveRepTimers(pausedDurationMs: number): void {
    if (pausedDurationMs <= 0) return;
    if (this.descentStartedAtMs !== null) this.descentStartedAtMs += pausedDurationMs;
    if (this.bottomEnteredAtMs !== null) this.bottomEnteredAtMs += pausedDurationMs;
    if (this.ascentStartedAtMs !== null) this.ascentStartedAtMs += pausedDurationMs;
  }

  processFrame(frame: PoseFrame, imageAspectRatio = 16 / 9): SquatLiveSnapshot {
    const { timestampMs } = frame;

    const metrics = frame.trackingOk
      ? computePoseJointMetrics(frame, {
          minVisibility: this.config.minVisibility,
          imageAspectRatio,
          baselineHipImageY: this.baselineHipImageY,
        })
      : null;

    const rawKneeValues = metrics
      ? [metrics.leftKneeAngleDeg, metrics.rightKneeAngleDeg].filter(
          (v): v is number => v !== null,
        )
      : [];

    const hasUsableKnee = frame.trackingOk && rawKneeValues.length > 0;

    if (!hasUsableKnee || !metrics) {
      if (this.trackingLostSinceMs === null) {
        this.trackingLostSinceMs = timestampMs;
      }

      const lostDuration = timestampMs - this.trackingLostSinceMs;
      this.trackingPaused = true;

      if (this.state !== 'idle') {
        this.emitFeedback({
          code: 'unstable_tracking',
          issue: 'Unstable or invalid tracking',
          measurement: !frame.trackingOk
            ? 'Pose tracking lost'
            : 'Lower-body knee landmarks occluded or low visibility',
          severity: lostDuration >= this.config.temporaryTrackingGraceMs ? 'error' : 'warning',
          correction: 'Step fully into frame with good lighting so hips, knees, and ankles are visible.',
          timestampMs,
        });
      }

      if (lostDuration >= this.config.temporaryTrackingGraceMs) {
        this.state = 'idle';
        this.clearTrackingBuffers();
      } else if (this.lastFrameTimestampMs !== null) {
        this.lastTrackingPausedDeltaMs += Math.max(0, timestampMs - this.lastFrameTimestampMs);
      }

      this.lastFrameTimestampMs = timestampMs;
      return this.getSnapshot(timestampMs);
    }

    // Recover from temporary tracking interruption without inflating phase durations.
    if (this.trackingLostSinceMs !== null) {
      this.shiftActiveRepTimers(this.lastTrackingPausedDeltaMs);
      this.lastTrackingPausedDeltaMs = 0;
      this.trackingLostSinceMs = null;
      this.trackingPaused = false;
    }

    this.lastFrameTimestampMs = timestampMs;
    this.landmarkSpace = metrics.space;

    const rawCompositeKnee =
      rawKneeValues.reduce((sum, v) => sum + v, 0) / rawKneeValues.length;

    const alpha = this.config.smoothingAlpha;
    this.smoothedLeftKnee = ema(this.smoothedLeftKnee, metrics.leftKneeAngleDeg, alpha);
    this.smoothedRightKnee = ema(this.smoothedRightKnee, metrics.rightKneeAngleDeg, alpha);
    this.smoothedKnee = ema(this.smoothedKnee, rawCompositeKnee, alpha);
    this.smoothedLeftHip = ema(this.smoothedLeftHip, metrics.leftHipAngleDeg, alpha);
    this.smoothedRightHip = ema(this.smoothedRightHip, metrics.rightHipAngleDeg, alpha);
    this.smoothedTorsoLean = ema(this.smoothedTorsoLean, metrics.torsoInclinationDeg, alpha);

    const knee = this.smoothedKnee!;

    // Evaluate form checks only during active squat phases (or standing alignment).
    if (this.state === 'descending' || this.state === 'bottom' || this.state === 'ascending') {
      const issues = evaluateFrameFormIssues({
        metrics: {
          ...metrics,
          leftKneeAngleDeg: this.smoothedLeftKnee,
          rightKneeAngleDeg: this.smoothedRightKnee,
          torsoInclinationDeg: this.smoothedTorsoLean,
        },
        timestampMs,
        config: this.config,
      });

      for (const issue of issues) {
        this.activeRepIssues.add(issue.code);
        this.emitFeedback(issue, this.validReps + 1);
      }

      if (this.smoothedTorsoLean !== null) {
        this.maxTorsoInRep =
          this.maxTorsoInRep === null
            ? this.smoothedTorsoLean
            : Math.max(this.maxTorsoInRep, this.smoothedTorsoLean);
      }

      if (this.smoothedLeftKnee !== null && this.smoothedRightKnee !== null) {
        const asym = Math.abs(this.smoothedLeftKnee - this.smoothedRightKnee);
        this.maxAsymmetryInRep =
          this.maxAsymmetryInRep === null ? asym : Math.max(this.maxAsymmetryInRep, asym);
      }
    }

    // Expire stale live feedback older than 3.5 seconds when not actively re-triggered.
    this.liveFeedback = this.liveFeedback.filter((fb) => timestampMs - fb.timestampMs <= 3500);

    // State machine transitions
    switch (this.state) {
      case 'idle': {
        if (knee >= this.config.standingKneeAngleDeg) {
          this.standingFrames += 1;
          if (metrics.hipMidpointImageY !== null) {
            this.baselineHipSamples.push(metrics.hipMidpointImageY);
          }
          if (this.standingFrames >= this.config.standingCalibrationFrames) {
            if (this.baselineHipSamples.length > 0) {
              const sumY = this.baselineHipSamples.reduce((a, b) => a + b, 0);
              this.baselineHipImageY = sumY / this.baselineHipSamples.length;
            }
            this.state = 'standing';
          }
        } else {
          this.standingFrames = 0;
          this.baselineHipSamples = [];
        }
        break;
      }

      case 'rep_completed': {
        const cooldownElapsed =
          this.lastCompletedRepAtMs === null ||
          timestampMs - this.lastCompletedRepAtMs >= this.config.cooldownMs;
        if (cooldownElapsed && knee >= this.config.standingKneeAngleDeg) {
          this.state = 'standing';
        }
        break;
      }

      case 'standing': {
        // Gently refresh standing baseline while upright.
        if (knee >= this.config.standingKneeAngleDeg && metrics.hipMidpointImageY !== null) {
          this.baselineHipImageY =
            this.baselineHipImageY === null
              ? metrics.hipMidpointImageY
              : 0.1 * metrics.hipMidpointImageY + 0.9 * this.baselineHipImageY;
        }

        const cooldownElapsed =
          this.lastCompletedRepAtMs === null ||
          timestampMs - this.lastCompletedRepAtMs >= this.config.cooldownMs;

        if (cooldownElapsed && knee <= this.config.descentStartKneeAngleDeg) {
          this.state = 'descending';
          this.descentStartedAtMs = timestampMs;
          this.minKneeAngleInRep = knee;
          this.maxHipDropInRep = metrics.hipDisplacementImage;
          this.currentDepth = null;
        }
        break;
      }

      case 'descending': {
        this.minKneeAngleInRep =
          this.minKneeAngleInRep === null ? knee : Math.min(this.minKneeAngleInRep, knee);
        if (metrics.hipDisplacementImage !== null) {
          this.maxHipDropInRep =
            this.maxHipDropInRep === null
              ? metrics.hipDisplacementImage
              : Math.max(this.maxHipDropInRep, metrics.hipDisplacementImage);
        }

        if (knee <= this.config.requiredBottomKneeAngleDeg) {
          this.state = 'bottom';
          this.bottomEnteredAtMs = timestampMs;
          this.currentDepth = classifySquatDepth(
            this.minKneeAngleInRep,
            this.maxHipDropInRep,
            this.config,
          );
        } else if (knee >= this.config.standingKneeAngleDeg) {
          // Returned to standing without ever reaching required depth -> incomplete squat.
          const attemptDuration =
            this.descentStartedAtMs !== null ? timestampMs - this.descentStartedAtMs : 0;
          if (attemptDuration >= 250) {
            this.incompleteReps += 1;
            this.emitFeedback({
              code: 'incomplete_depth',
              issue: 'Incomplete depth',
              measurement: `Min knee angle ${Math.round(this.minKneeAngleInRep)}° (required <= ${this.config.requiredBottomKneeAngleDeg}°)`,
              severity: 'warning',
              correction: 'Lower hips slightly deeper until thighs approach parallel before standing.',
              timestampMs,
            });
          }
          this.clearActiveRep();
          this.state = 'standing';
        }
        break;
      }

      case 'bottom': {
        if (knee < (this.minKneeAngleInRep ?? knee)) {
          this.minKneeAngleInRep = knee;
        }
        if (metrics.hipDisplacementImage !== null) {
          this.maxHipDropInRep =
            this.maxHipDropInRep === null
              ? metrics.hipDisplacementImage
              : Math.max(this.maxHipDropInRep, metrics.hipDisplacementImage);
        }
        if (this.minKneeAngleInRep !== null) {
          this.currentDepth = classifySquatDepth(
            this.minKneeAngleInRep,
            this.maxHipDropInRep,
            this.config,
          );
        }

        const exitThreshold =
          (this.minKneeAngleInRep ?? knee) + this.config.bottomExitHysteresisDeg;
        if (knee >= exitThreshold) {
          this.state = 'ascending';
          this.ascentStartedAtMs = timestampMs;
        }
        break;
      }

      case 'ascending': {
        // Handle re-dip back toward bottom without resetting descent or double-counting.
        if (
          this.minKneeAngleInRep !== null &&
          knee <= this.config.requiredBottomKneeAngleDeg &&
          knee < this.minKneeAngleInRep
        ) {
          this.minKneeAngleInRep = knee;
          this.state = 'bottom';
          this.ascentStartedAtMs = null;
          this.currentDepth = classifySquatDepth(
            this.minKneeAngleInRep,
            this.maxHipDropInRep,
            this.config,
          );
          break;
        }

        if (knee >= this.config.standingKneeAngleDeg) {
          const descentStart = this.descentStartedAtMs ?? timestampMs;
          const bottomStart = this.bottomEnteredAtMs ?? timestampMs;
          const ascentStart = this.ascentStartedAtMs ?? timestampMs;

          const descentMs = Math.max(0, bottomStart - descentStart);
          const bottomPauseMs = Math.max(0, ascentStart - bottomStart);
          const ascentMs = Math.max(0, timestampMs - ascentStart);
          const totalMs = timestampMs - descentStart;

          const cooldownOk =
            this.lastCompletedRepAtMs === null ||
            timestampMs - this.lastCompletedRepAtMs >= this.config.cooldownMs;

          if (totalMs >= this.config.minRepDurationMs && cooldownOk && this.minKneeAngleInRep !== null) {
            const repNumber = this.validReps + 1;
            const tempo = formatRepTempo(descentMs, bottomPauseMs, ascentMs);
            const depth = classifySquatDepth(
              this.minKneeAngleInRep,
              this.maxHipDropInRep,
              this.config,
            );

            this.validReps = repNumber;
            this.latestTempo = tempo;
            this.currentDepth = depth;
            this.lastCompletedRepAtMs = timestampMs;

            const repRecord: CompletedSquatRep = {
              repNumber,
              timestampMs,
              minKneeAngleDeg: Number(this.minKneeAngleInRep.toFixed(1)),
              maxHipDisplacement:
                this.maxHipDropInRep !== null
                  ? Number(this.maxHipDropInRep.toFixed(3))
                  : null,
              depth,
              tempo,
              maxTorsoInclinationDeg:
                this.maxTorsoInRep !== null ? Number(this.maxTorsoInRep.toFixed(1)) : null,
              maxAsymmetryDeg:
                this.maxAsymmetryInRep !== null ? Number(this.maxAsymmetryInRep.toFixed(1)) : null,
              feedbackIssues: Array.from(this.activeRepIssues),
            };

            this.completedReps = [repRecord, ...this.completedReps].slice(0, 50);
            this.clearActiveRep();
            this.currentDepth = depth;
            this.state = 'rep_completed';
          } else {
            // Movement was too brief (glitch/bounce); reset cleanly without counting.
            this.clearActiveRep();
            this.state = 'standing';
          }
        }
        break;
      }
    }

    return this.getSnapshot(timestampMs);
  }

  getSnapshot(nowMs?: number): SquatLiveSnapshot {
    const currentRepElapsedMs =
      this.descentStartedAtMs !== null &&
      nowMs !== undefined &&
      (this.state === 'descending' || this.state === 'bottom' || this.state === 'ascending')
        ? Math.max(0, Math.round(nowMs - this.descentStartedAtMs))
        : 0;

    return {
      state: this.state,
      landmarkSpace: this.landmarkSpace,
      validReps: this.validReps,
      incompleteReps: this.incompleteReps,
      totalAttempts: this.validReps + this.incompleteReps,
      leftKneeAngleDeg: this.smoothedLeftKnee,
      rightKneeAngleDeg: this.smoothedRightKnee,
      smoothedKneeAngleDeg: this.smoothedKnee,
      leftHipAngleDeg: this.smoothedLeftHip,
      rightHipAngleDeg: this.smoothedRightHip,
      torsoInclinationDeg: this.smoothedTorsoLean,
      hipDisplacementImage:
        this.maxHipDropInRep !== null ? this.maxHipDropInRep : null,
      currentDepth: this.currentDepth,
      currentRepElapsedMs,
      latestTempo: this.latestTempo,
      completedReps: this.completedReps,
      liveFeedback: this.liveFeedback,
      feedbackHistory: this.feedbackHistory,
      trackingPaused: this.trackingPaused,
    };
  }
}
