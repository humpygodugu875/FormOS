import { useCallback, useEffect, useRef, useState } from 'react';
import {
  canStartCamera,
  classifyCameraError,
  stopMediaStream,
  type CameraErrorInfo,
  type CameraStatus,
} from './cameraLifecycle';

export interface CameraResolution {
  width: number;
  height: number;
}

interface UseCameraStreamOptions {
  onDiagnostic?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

/**
 * Manages explicit webcam permission, stream lifecycle, disconnect handling, and cleanup.
 */
export function useCameraStream(options: UseCameraStreamOptions = {}) {
  const { onDiagnostic } = options;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const statusRef = useRef<CameraStatus>('idle');
  const operationIdRef = useRef(0);
  const isMountedRef = useRef(true);
  const trackCleanupRef = useRef<(() => void) | null>(null);

  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('idle');
  const [cameraError, setCameraError] = useState<CameraErrorInfo | null>(null);
  const [resolution, setResolution] = useState<CameraResolution | null>(null);

  const updateStatus = useCallback((next: CameraStatus) => {
    statusRef.current = next;
    if (isMountedRef.current) {
      setCameraStatus(next);
    }
  }, []);

  const releaseCurrentStream = useCallback(() => {
    if (trackCleanupRef.current) {
      trackCleanupRef.current();
      trackCleanupRef.current = null;
    }
    const stopped = stopMediaStream(streamRef.current, videoRef.current);
    streamRef.current = null;
    if (isMountedRef.current) {
      setResolution(null);
    }
    return stopped;
  }, []);

  const stopCamera = useCallback(() => {
    operationIdRef.current += 1;
    if (statusRef.current === 'idle' && !streamRef.current) {
      return;
    }

    updateStatus('stopping');
    const stoppedCount = releaseCurrentStream();
    updateStatus('idle');
    onDiagnostic?.('info', `Camera stopped (${stoppedCount} stream track(s) released).`);
  }, [onDiagnostic, releaseCurrentStream, updateStatus]);

  const startCamera = useCallback(async () => {
    if (!canStartCamera(statusRef.current)) {
      onDiagnostic?.('warn', `Ignored Start Camera while status is "${statusRef.current}".`);
      return false;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      const errorInfo: CameraErrorInfo = {
        code: 'unsupported',
        message: 'Browser mediaDevices.getUserMedia API is unavailable in this context.',
      };
      if (isMountedRef.current) {
        setCameraError(errorInfo);
      }
      updateStatus('error');
      onDiagnostic?.('error', errorInfo.message);
      return false;
    }

    const opId = ++operationIdRef.current;
    if (isMountedRef.current) {
      setCameraError(null);
    }
    updateStatus('requesting');
    onDiagnostic?.('info', 'Requesting webcam permission...');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      // Guard against unmount, Stop, or Restart occurring while permission prompt was open.
      if (!isMountedRef.current || opId !== operationIdRef.current) {
        stopMediaStream(stream);
        return false;
      }

      const videoTracks = stream.getVideoTracks();
      if (videoTracks.length === 0) {
        stopMediaStream(stream);
        const noTrackError: CameraErrorInfo = {
          code: 'device_not_found',
          message: 'Acquired MediaStream contains no active video tracks.',
        };
        setCameraError(noTrackError);
        updateStatus('error');
        onDiagnostic?.('error', noTrackError.message);
        return false;
      }

      streamRef.current = stream;

      const handleTrackEnded = () => {
        if (!isMountedRef.current || opId !== operationIdRef.current) {
          return;
        }
        releaseCurrentStream();
        const endedError: CameraErrorInfo = {
          code: 'stream_ended',
          message: 'Webcam stream ended unexpectedly or the camera was disconnected.',
        };
        setCameraError(endedError);
        updateStatus('error');
        onDiagnostic?.('error', endedError.message);
      };

      for (const track of videoTracks) {
        track.addEventListener('ended', handleTrackEnded);
      }
      trackCleanupRef.current = () => {
        for (const track of videoTracks) {
          track.removeEventListener('ended', handleTrackEnded);
        }
      };

      const video = videoRef.current;
      if (video) {
        const updateVideoResolution = () => {
          if (isMountedRef.current && video.videoWidth > 0 && video.videoHeight > 0) {
            setResolution({ width: video.videoWidth, height: video.videoHeight });
          }
        };
        video.addEventListener('loadedmetadata', updateVideoResolution, { once: true });
        video.srcObject = stream;
        await video.play();
        if (!isMountedRef.current || opId !== operationIdRef.current) {
          video.removeEventListener('loadedmetadata', updateVideoResolution);
          releaseCurrentStream();
          return false;
        }
        updateVideoResolution();
      }

      updateStatus('active');
      onDiagnostic?.('info', 'Webcam stream active.');
      return true;
    } catch (error) {
      if (!isMountedRef.current || opId !== operationIdRef.current) {
        return false;
      }
      releaseCurrentStream();
      const classified = classifyCameraError(error);
      setCameraError(classified);
      updateStatus('error');
      onDiagnostic?.('error', `Camera error (${classified.code}): ${classified.message}`);
      return false;
    }
  }, [onDiagnostic, releaseCurrentStream, updateStatus]);

  const restartCamera = useCallback(async () => {
    stopCamera();
    return startCamera();
  }, [startCamera, stopCamera]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      operationIdRef.current += 1;
      if (trackCleanupRef.current) {
        trackCleanupRef.current();
        trackCleanupRef.current = null;
      }
      stopMediaStream(streamRef.current, videoRef.current);
      streamRef.current = null;
    };
  }, []);

  return {
    videoRef,
    streamRef,
    cameraStatus,
    cameraError,
    resolution,
    startCamera,
    stopCamera,
    restartCamera,
  };
}
