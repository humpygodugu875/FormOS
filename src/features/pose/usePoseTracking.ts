import { useEffect, useRef } from 'react';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { PoseFrame } from '../../types/contracts';
import type { CameraStatus } from '../camera/cameraLifecycle';
import { acquirePoseLandmarkerLease } from './poseLandmarkerService';
import {
  evaluatePoseTelemetry,
  nextMonotonicTimestamp,
  RollingPerformanceTracker,
  type PoseDelegate,
  type PoseModelStatus,
  type PoseTelemetrySnapshot,
} from './poseMetrics';
import { clearPoseCanvas, renderPoseOverlay } from './poseRenderer';

interface UsePoseTrackingOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  cameraStatus: CameraStatus;
  mirrored: boolean;
  onModelStatusChange: (status: PoseModelStatus, delegate: PoseDelegate | null, error?: string) => void;
  onTelemetryUpdate: (telemetry: PoseTelemetrySnapshot) => void;
  onPoseFrame?: (frame: PoseFrame, aspectRatio: number) => void;
  onDiagnostic: (level: 'info' | 'warn' | 'error', message: string) => void;
}

const TELEMETRY_THROTTLE_MS = 200;

const IDLE_TELEMETRY: PoseTelemetrySnapshot = {
  detectedPeople: 0,
  averageVisibility: null,
  fps: 0,
  inferenceMs: 0,
  trackingStatus: 'idle',
};

/**
 * Coordinates MediaPipe PoseLandmarker initialization and the per-frame rAF inference loop
 * without per-frame React re-renders or overlapping inference calls.
 */
export function usePoseTracking(options: UsePoseTrackingOptions) {
  const {
    videoRef,
    canvasRef,
    cameraStatus,
    mirrored,
    onModelStatusChange,
    onTelemetryUpdate,
    onPoseFrame,
    onDiagnostic,
  } = options;

  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const mirroredRef = useRef(mirrored);
  mirroredRef.current = mirrored;

  const callbacksRef = useRef({
    onModelStatusChange,
    onTelemetryUpdate,
    onPoseFrame,
    onDiagnostic,
  });
  callbacksRef.current = {
    onModelStatusChange,
    onTelemetryUpdate,
    onPoseFrame,
    onDiagnostic,
  };

  const rafIdRef = useRef<number | null>(null);
  const loopSessionRef = useRef(0);
  const isInferringRef = useRef(false);
  const lastVideoTimeRef = useRef(-1);
  const lastTimestampMsRef = useRef(0);
  const lastTelemetryEmitMsRef = useRef(0);
  const lastTrackingStatusRef = useRef<PoseTelemetrySnapshot['trackingStatus']>('idle');
  const perfTrackerRef = useRef(new RollingPerformanceTracker(20));

  // Acquire PoseLandmarker once per mounted lifecycle; dispose via ref-count on unmount.
  useEffect(() => {
    let cancelled = false;
    callbacksRef.current.onModelStatusChange('loading', null);
    callbacksRef.current.onDiagnostic('info', 'Loading MediaPipe PoseLandmarker...');

    const lease = acquirePoseLandmarkerLease((warnMsg) => {
      if (!cancelled) {
        callbacksRef.current.onDiagnostic('warn', warnMsg);
      }
    });

    lease.promise
      .then((handle) => {
        if (cancelled) {
          lease.release();
          return;
        }
        landmarkerRef.current = handle.landmarker;
        callbacksRef.current.onModelStatusChange('ready', handle.delegate);
        callbacksRef.current.onDiagnostic(
          'info',
          `PoseLandmarker ready (${handle.delegate} delegate, VIDEO mode).`,
        );
      })
      .catch((error) => {
        if (cancelled) return;
        const message =
          error instanceof Error ? error.message : 'Failed to initialize PoseLandmarker.';
        callbacksRef.current.onModelStatusChange('error', null, message);
        callbacksRef.current.onDiagnostic('error', `PoseLandmarker init failed: ${message}`);
      });

    return () => {
      cancelled = true;
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      landmarkerRef.current = null;
      lease.release();
    };
  }, []);

  // Run rAF pose detection only while cameraStatus === 'active'.
  useEffect(() => {
    if (cameraStatus !== 'active') {
      loopSessionRef.current += 1;
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      isInferringRef.current = false;
      lastVideoTimeRef.current = -1;
      lastTrackingStatusRef.current = 'idle';
      perfTrackerRef.current.reset();
      clearPoseCanvas(canvasRef.current);
      callbacksRef.current.onTelemetryUpdate(IDLE_TELEMETRY);
      return;
    }

    const sessionId = ++loopSessionRef.current;

    const tick = () => {
      if (sessionId !== loopSessionRef.current) {
        return;
      }

      const video = videoRef.current;
      const canvas = canvasRef.current;
      const landmarker = landmarkerRef.current;

      if (video && canvas && landmarker && video.readyState >= 2 && !isInferringRef.current) {
        if (video.currentTime !== lastVideoTimeRef.current) {
          lastVideoTimeRef.current = video.currentTime;
          isInferringRef.current = true;

          try {
            const nowMs = performance.now();
            const timestampMs = nextMonotonicTimestamp(nowMs, lastTimestampMsRef.current);
            lastTimestampMsRef.current = timestampMs;

            const t0 = performance.now();
            const result = landmarker.detectForVideo(video, timestampMs);
            const t1 = performance.now();

            const perf = perfTrackerRef.current.record(timestampMs, t1 - t0);
            const primaryLandmarks = result.landmarks[0];

            renderPoseOverlay(canvas, video, primaryLandmarks, {
              mirrored: mirroredRef.current,
            });

            const snapshot = evaluatePoseTelemetry({
              allPoses: result.landmarks,
              fps: perf.fps,
              inferenceMs: perf.avgInferenceMs,
            });

            const aspectRatio =
              video.videoWidth > 0 && video.videoHeight > 0
                ? video.videoWidth / video.videoHeight
                : 16 / 9;

            callbacksRef.current.onPoseFrame?.(
              {
                timestampMs,
                landmarks: primaryLandmarks ?? [],
                worldLandmarks: result.worldLandmarks?.[0],
                trackingOk: snapshot.trackingStatus === 'tracking',
                inferenceMs: t1 - t0,
                fps: perf.fps,
              },
              aspectRatio,
            );

            const statusChanged = snapshot.trackingStatus !== lastTrackingStatusRef.current;
            const throttleElapsed = nowMs - lastTelemetryEmitMsRef.current >= TELEMETRY_THROTTLE_MS;

            if (statusChanged) {
              if (snapshot.trackingStatus === 'tracking_lost') {
                callbacksRef.current.onDiagnostic('warn', 'Pose tracking lost (no valid 33-landmark pose).');
              } else if (snapshot.trackingStatus === 'tracking') {
                callbacksRef.current.onDiagnostic('info', 'Pose tracking locked.');
              }
              lastTrackingStatusRef.current = snapshot.trackingStatus;
            }

            if (statusChanged || throttleElapsed) {
              lastTelemetryEmitMsRef.current = nowMs;
              callbacksRef.current.onTelemetryUpdate(snapshot);
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : 'Pose inference error';
            callbacksRef.current.onDiagnostic('error', `Inference interrupted: ${message}`);
          } finally {
            isInferringRef.current = false;
          }
        }
      }

      if (sessionId === loopSessionRef.current) {
        rafIdRef.current = requestAnimationFrame(tick);
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);

    return () => {
      loopSessionRef.current += 1;
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      isInferringRef.current = false;
      perfTrackerRef.current.reset();
    };
  }, [cameraStatus, canvasRef, videoRef]);
}
