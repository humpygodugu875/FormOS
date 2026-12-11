import { DrawingUtils, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';

export interface RenderPoseOptions {
  mirrored: boolean;
  minVisibility?: number;
}

/**
 * Clears the pose overlay canvas safely.
 */
export function clearPoseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/**
 * Draws pose joints and skeletal connections onto a Canvas 2D overlay aligned to the video frame.
 * Runs imperatively in requestAnimationFrame without triggering React state updates.
 */
export function renderPoseOverlay(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  landmarks: NormalizedLandmark[] | undefined,
  options: RenderPoseOptions,
): void {
  const { mirrored, minVisibility = 0.4 } = options;

  if (video.videoWidth > 0 && video.videoHeight > 0) {
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!landmarks || landmarks.length === 0) {
    ctx.restore();
    return;
  }

  if (mirrored) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }

  const drawingUtils = new DrawingUtils(ctx);

  const visibleLandmarks = landmarks.filter(
    (lm) => typeof lm.visibility !== 'number' || lm.visibility >= minVisibility,
  );

  drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS, {
    color: '#38bdf8',
    lineWidth: 3,
  });

  drawingUtils.drawLandmarks(visibleLandmarks, {
    color: '#34d399',
    fillColor: '#0f172a',
    lineWidth: 2,
    radius: 4,
  });

  ctx.restore();
}
