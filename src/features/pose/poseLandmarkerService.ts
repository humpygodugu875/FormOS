import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { PoseDelegate } from './poseMetrics';

export const MEDIAPIPE_WASM_PATH = '/wasm';
export const POSE_MODEL_PATH = '/models/pose_landmarker_lite.task';

export interface PoseLandmarkerHandle {
  landmarker: PoseLandmarker;
  delegate: PoseDelegate;
}

export interface PoseLandmarkerLease {
  promise: Promise<PoseLandmarkerHandle>;
  release: () => void;
}

interface ServiceState {
  instance: PoseLandmarkerHandle | null;
  inFlight: Promise<PoseLandmarkerHandle> | null;
  refCount: number;
}

const state: ServiceState = {
  instance: null,
  inFlight: null,
  refCount: 0,
};

async function createPoseLandmarkerWithFallback(
  onWarn?: (message: string) => void,
): Promise<PoseLandmarkerHandle> {
  const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_PATH);

  const baseOptions = {
    modelAssetPath: POSE_MODEL_PATH,
  };

  const sharedOptions = {
    runningMode: 'VIDEO' as const,
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    outputSegmentationMasks: false,
  };

  try {
    const landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: { ...baseOptions, delegate: 'GPU' },
      ...sharedOptions,
    });
    return { landmarker, delegate: 'GPU' };
  } catch (gpuError) {
    const reason = gpuError instanceof Error ? gpuError.message : 'Unknown GPU init error';
    onWarn?.(`GPU delegate unavailable (${reason}); falling back to CPU delegate.`);
    const landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: { ...baseOptions, delegate: 'CPU' },
      ...sharedOptions,
    });
    return { landmarker, delegate: 'CPU' };
  }
}

/**
 * Acquires an idempotent lease on a shared PoseLandmarker instance so the model is not
 * initialized repeatedly across camera restarts and cleans up safely under React StrictMode.
 */
export function acquirePoseLandmarkerLease(
  onWarn?: (message: string) => void,
): PoseLandmarkerLease {
  state.refCount += 1;
  let released = false;

  const release = () => {
    if (released) return;
    released = true;
    state.refCount = Math.max(0, state.refCount - 1);
    if (state.refCount === 0 && state.instance) {
      state.instance.landmarker.close();
      state.instance = null;
    }
  };

  let promise: Promise<PoseLandmarkerHandle>;

  if (state.instance) {
    promise = Promise.resolve(state.instance);
  } else {
    if (!state.inFlight) {
      state.inFlight = createPoseLandmarkerWithFallback(onWarn)
        .then((handle) => {
          if (state.refCount <= 0) {
            handle.landmarker.close();
            throw new Error('PoseLandmarker initialization cancelled before completion.');
          }
          state.instance = handle;
          return handle;
        })
        .finally(() => {
          state.inFlight = null;
        });
    }
    promise = state.inFlight.catch((error) => {
      release();
      throw error;
    });
  }

  return { promise, release };
}
