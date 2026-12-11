import { describe, expect, it, vi } from 'vitest';
import {
  canStartCamera,
  canStopCamera,
  classifyCameraError,
  stopMediaStream,
} from '../src/features/camera/cameraLifecycle';
import {
  computeAverageLandmarkVisibility,
  evaluatePoseTelemetry,
  EXPECTED_POSE_LANDMARKS,
  isValidPoseLandmarks,
  nextMonotonicTimestamp,
  RollingPerformanceTracker,
} from '../src/features/pose/poseMetrics';
import type { PoseLandmark } from '../src/types/contracts';

function makeLandmarks(count: number, visibility = 0.9): PoseLandmark[] {
  return Array.from({ length: count }, (_, idx) => ({
    x: (idx % 10) * 0.1,
    y: Math.floor(idx / 10) * 0.2,
    z: 0,
    visibility,
  }));
}

describe('Phase 1 landmark validation and tracking states', () => {
  it('validates 33 high-visibility landmarks as valid pose', () => {
    const landmarks = makeLandmarks(EXPECTED_POSE_LANDMARKS, 0.85);
    const result = isValidPoseLandmarks(landmarks);
    expect(result.valid).toBe(true);
    expect(result.averageVisibility).toBeCloseTo(0.85, 5);
  });

  it('rejects missing or incomplete landmark arrays', () => {
    expect(isValidPoseLandmarks(undefined)).toEqual({ valid: false, averageVisibility: null });
    expect(isValidPoseLandmarks(makeLandmarks(12, 0.95))).toEqual({
      valid: false,
      averageVisibility: null,
    });
  });

  it('rejects poses below the minimum average visibility threshold', () => {
    const landmarks = makeLandmarks(EXPECTED_POSE_LANDMARKS, 0.2);
    const result = isValidPoseLandmarks(landmarks, 0.45);
    expect(result.valid).toBe(false);
    expect(result.averageVisibility).toBeCloseTo(0.2, 5);
  });

  it('clamps out-of-range landmark visibilities safely', () => {
    const avg = computeAverageLandmarkVisibility([
      { x: 0, y: 0, z: 0, visibility: 1.5 },
      { x: 0, y: 0, z: 0, visibility: -0.5 },
    ]);
    expect(avg).toBeCloseTo(0.5, 5);
  });

  it('transitions trackingStatus cleanly between tracking and tracking_lost', () => {
    const active = evaluatePoseTelemetry({
      allPoses: [makeLandmarks(33, 0.8)],
      fps: 24,
      inferenceMs: 12.5,
    });
    expect(active.trackingStatus).toBe('tracking');
    expect(active.detectedPeople).toBe(1);

    const lost = evaluatePoseTelemetry({
      allPoses: [],
      fps: 24,
      inferenceMs: 8.0,
    });
    expect(lost.trackingStatus).toBe('tracking_lost');
    expect(lost.detectedPeople).toBe(0);
    expect(lost.averageVisibility).toBeNull();
  });
});

describe('Phase 1 diagnostics and monotonic timing calculations', () => {
  it('guarantees strictly increasing timestamps for MediaPipe VIDEO mode', () => {
    expect(nextMonotonicTimestamp(100, 90)).toBe(100);
    expect(nextMonotonicTimestamp(90, 100)).toBeGreaterThan(100);
    expect(nextMonotonicTimestamp(100, 100)).toBeGreaterThan(100);
    expect(nextMonotonicTimestamp(Number.NaN, 100)).toBeGreaterThan(100);
  });

  it('calculates rolling FPS and average inference time accurately and resets to zero', () => {
    const tracker = new RollingPerformanceTracker(5);
    expect(tracker.getFps()).toBe(0);
    expect(tracker.getAvgInferenceMs()).toBe(0);

    // 4 frames spaced 50ms apart => 20 FPS, inference durations [10, 12, 14, 16] => avg 13ms
    tracker.record(1000, 10);
    tracker.record(1050, 12);
    tracker.record(1100, 14);
    const metrics = tracker.record(1150, 16);

    expect(metrics.fps).toBeCloseTo(20, 4);
    expect(metrics.avgInferenceMs).toBeCloseTo(13, 4);

    tracker.reset();
    expect(tracker.getFps()).toBe(0);
    expect(tracker.getAvgInferenceMs()).toBe(0);
  });
});

describe('Phase 1 camera lifecycle and error classification', () => {
  it('classifies standard getUserMedia DOMException names deterministically', () => {
    expect(classifyCameraError({ name: 'NotAllowedError' }).code).toBe('permission_denied');
    expect(classifyCameraError({ name: 'NotFoundError' }).code).toBe('device_not_found');
    expect(classifyCameraError({ name: 'NotReadableError' }).code).toBe('device_in_use');
    expect(classifyCameraError({ name: 'OverconstrainedError' }).code).toBe('unsupported');
    expect(classifyCameraError(new Error('boom')).code).toBe('unknown');
  });

  it('prevents starting concurrent camera sessions', () => {
    expect(canStartCamera('idle')).toBe(true);
    expect(canStartCamera('error')).toBe(true);
    expect(canStartCamera('requesting')).toBe(false);
    expect(canStartCamera('active')).toBe(false);
    expect(canStartCamera('stopping')).toBe(false);

    expect(canStopCamera('active')).toBe(true);
    expect(canStopCamera('requesting')).toBe(true);
    expect(canStopCamera('idle')).toBe(false);
  });

  it('stops all MediaStream tracks and clears video srcObject on shutdown', () => {
    const trackStopA = vi.fn();
    const trackStopB = vi.fn();
    const stream = {
      getTracks: () => [{ stop: trackStopA }, { stop: trackStopB }],
    };
    const video = { srcObject: stream as unknown };

    const count = stopMediaStream(stream, video);
    expect(count).toBe(2);
    expect(trackStopA).toHaveBeenCalledTimes(1);
    expect(trackStopB).toHaveBeenCalledTimes(1);
    expect(video.srcObject).toBeNull();
  });
});
