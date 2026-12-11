export type CameraStatus = 'idle' | 'requesting' | 'active' | 'stopping' | 'error';

export type CameraErrorCode =
  | 'permission_denied'
  | 'device_not_found'
  | 'device_in_use'
  | 'unsupported'
  | 'stream_ended'
  | 'unknown';

export interface CameraErrorInfo {
  code: CameraErrorCode;
  message: string;
}

export interface StreamTrackLike {
  stop: () => void;
}

export interface MediaStreamLike {
  getTracks: () => StreamTrackLike[];
}

export interface VideoElementLike {
  srcObject: unknown;
}

/**
 * Maps browser getUserMedia / track errors into deterministic camera error codes.
 */
export function classifyCameraError(error: unknown): CameraErrorInfo {
  if (!error || typeof error !== 'object') {
    return {
      code: 'unknown',
      message: 'Unable to access the webcam due to an unexpected error.',
    };
  }

  const name = 'name' in error && typeof error.name === 'string' ? error.name : '';
  const rawMessage =
    'message' in error && typeof error.message === 'string' ? error.message : '';

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return {
        code: 'permission_denied',
        message: 'Camera permission was denied. Allow webcam access in your browser and try again.',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        code: 'device_not_found',
        message: 'No webcam device was found. Connect a camera and try again.',
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        code: 'device_in_use',
        message: 'Webcam is unavailable or already in use by another application.',
      };
    case 'OverconstrainedError':
      return {
        code: 'unsupported',
        message: 'Requested camera resolution is unsupported by the available webcam.',
      };
    default:
      return {
        code: 'unknown',
        message: rawMessage || 'Unable to access the webcam.',
      };
  }
}

/**
 * Stops all tracks on a MediaStream and clears the video element's srcObject.
 */
export function stopMediaStream(
  stream: MediaStreamLike | null | undefined,
  videoElement?: VideoElementLike | null,
): number {
  let stoppedCount = 0;

  if (stream) {
    for (const track of stream.getTracks()) {
      track.stop();
      stoppedCount += 1;
    }
  }

  if (videoElement) {
    videoElement.srcObject = null;
  }

  return stoppedCount;
}

/**
 * Prevents concurrent getUserMedia sessions while a session is starting, active, or stopping.
 */
export function canStartCamera(status: CameraStatus): boolean {
  return status === 'idle' || status === 'error';
}

export function canStopCamera(status: CameraStatus): boolean {
  return status === 'active' || status === 'requesting';
}
