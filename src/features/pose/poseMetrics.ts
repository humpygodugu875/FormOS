import type { PoseLandmark } from '../../types/contracts';

export type PoseModelStatus = 'uninitialized' | 'loading' | 'ready' | 'error';
export type PoseDelegate = 'GPU' | 'CPU';
export type TrackingStatus = 'idle' | 'tracking' | 'tracking_lost';

export const EXPECTED_POSE_LANDMARKS = 33;
export const DEFAULT_MIN_VISIBILITY = 0.45;

export interface PoseTelemetrySnapshot {
  detectedPeople: number;
  averageVisibility: number | null;
  fps: number;
  inferenceMs: number;
  trackingStatus: TrackingStatus;
}

/**
 * Guarantees strictly monotonic timestamps required by MediaPipe VIDEO runningMode.
 */
export function nextMonotonicTimestamp(nowMs: number, lastTimestampMs: number): number {
  if (!Number.isFinite(nowMs)) {
    return lastTimestampMs + 1;
  }
  return nowMs > lastTimestampMs ? nowMs : lastTimestampMs + 0.01;
}

/**
 * Computes average visibility across pose landmarks that provide a finite visibility score.
 */
export function computeAverageLandmarkVisibility(landmarks: PoseLandmark[]): number | null {
  if (landmarks.length === 0) {
    return null;
  }

  let sum = 0;
  let count = 0;
  for (const lm of landmarks) {
    if (typeof lm.visibility === 'number' && Number.isFinite(lm.visibility)) {
      sum += Math.min(1, Math.max(0, lm.visibility));
      count += 1;
    }
  }

  return count > 0 ? sum / count : null;
}

/**
 * Validates whether a detected pose frame represents reliable tracking.
 */
export function isValidPoseLandmarks(
  landmarks: PoseLandmark[] | undefined,
  minAverageVisibility: number = DEFAULT_MIN_VISIBILITY,
): { valid: boolean; averageVisibility: number | null } {
  if (!landmarks || landmarks.length < EXPECTED_POSE_LANDMARKS) {
    return { valid: false, averageVisibility: null };
  }

  const averageVisibility = computeAverageLandmarkVisibility(landmarks);
  if (averageVisibility === null) {
    return { valid: true, averageVisibility: null };
  }

  return {
    valid: averageVisibility >= minAverageVisibility,
    averageVisibility,
  };
}

/**
 * Computes next tracking status from observed MediaPipe landmarks.
 */
export function evaluatePoseTelemetry(params: {
  allPoses: PoseLandmark[][];
  fps: number;
  inferenceMs: number;
  minAverageVisibility?: number;
}): PoseTelemetrySnapshot {
  const { allPoses, fps, inferenceMs, minAverageVisibility = DEFAULT_MIN_VISIBILITY } = params;
  const detectedPeople = allPoses.length;
  const primaryPose = allPoses[0];
  const validation = isValidPoseLandmarks(primaryPose, minAverageVisibility);

  return {
    detectedPeople,
    averageVisibility: validation.averageVisibility,
    fps: Number.isFinite(fps) && fps >= 0 ? fps : 0,
    inferenceMs: Number.isFinite(inferenceMs) && inferenceMs >= 0 ? inferenceMs : 0,
    trackingStatus: validation.valid ? 'tracking' : 'tracking_lost',
  };
}

/**
 * Sliding-window tracker for actual inference FPS and frame processing time.
 */
export class RollingPerformanceTracker {
  private readonly maxSamples: number;
  private frameTimestampsMs: number[] = [];
  private inferenceDurationsMs: number[] = [];

  constructor(maxSamples = 20) {
    this.maxSamples = Math.max(2, maxSamples);
  }

  record(frameTimestampMs: number, inferenceDurationMs: number): {
    fps: number;
    avgInferenceMs: number;
  } {
    if (Number.isFinite(frameTimestampMs)) {
      this.frameTimestampsMs.push(frameTimestampMs);
      if (this.frameTimestampsMs.length > this.maxSamples) {
        this.frameTimestampsMs.shift();
      }
    }

    if (Number.isFinite(inferenceDurationMs) && inferenceDurationMs >= 0) {
      this.inferenceDurationsMs.push(inferenceDurationMs);
      if (this.inferenceDurationsMs.length > this.maxSamples) {
        this.inferenceDurationsMs.shift();
      }
    }

    return {
      fps: this.getFps(),
      avgInferenceMs: this.getAvgInferenceMs(),
    };
  }

  getFps(): number {
    if (this.frameTimestampsMs.length < 2) {
      return 0;
    }
    const first = this.frameTimestampsMs[0];
    const last = this.frameTimestampsMs[this.frameTimestampsMs.length - 1];
    const elapsedMs = last - first;
    if (elapsedMs <= 0) {
      return 0;
    }
    return ((this.frameTimestampsMs.length - 1) * 1000) / elapsedMs;
  }

  getAvgInferenceMs(): number {
    if (this.inferenceDurationsMs.length === 0) {
      return 0;
    }
    const sum = this.inferenceDurationsMs.reduce((acc, val) => acc + val, 0);
    return sum / this.inferenceDurationsMs.length;
  }

  reset(): void {
    this.frameTimestampsMs = [];
    this.inferenceDurationsMs = [];
  }
}
