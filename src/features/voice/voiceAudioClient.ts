import {
  base64ToInt16Pcm,
  downsampleFloat32ToInt16Pcm,
  int16PcmToBase64,
  pcm16ToFloat32,
} from './audioCodec';
import { VOICE_INPUT_SAMPLE_RATE, VOICE_OUTPUT_SAMPLE_RATE } from './voiceTypes';

export interface VoiceAudioIO {
  requestAndPrepare: () => Promise<void>;
  startCapture: (onPcmBase64Chunk: (base64Pcm16: string) => void) => Promise<void>;
  enqueuePlayback: (base64Pcm16: string, sampleRate?: number) => void;
  clearPlayback: () => void;
  setPlaybackChangeHandler: (handler: (isPlaying: boolean) => void) => void;
  stop: () => Promise<void>;
}

const WORKLET_SOURCE = `
class FormosMicProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor('formos-mic-processor', FormosMicProcessor);
`;

export function classifyMicrophoneError(error: unknown): {
  code: 'permission_denied' | 'mic_unavailable' | 'audio_unsupported';
  message: string;
} {
  if (!error || typeof error !== 'object') {
    return {
      code: 'mic_unavailable',
      message: 'Unable to access microphone.',
    };
  }

  const name = 'name' in error && typeof error.name === 'string' ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return {
        code: 'permission_denied',
        message: 'Microphone permission was denied. Allow microphone access and try again.',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        code: 'mic_unavailable',
        message: 'No microphone device found. Connect a microphone and try again.',
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        code: 'mic_unavailable',
        message: 'Microphone is unavailable or already in use by another application.',
      };
    default:
      return {
        code: 'mic_unavailable',
        message:
          'message' in error && typeof error.message === 'string'
            ? error.message
            : 'Unable to access microphone.',
      };
  }
}

/**
 * Browser Web Audio implementation for 16 kHz mono PCM capture and 24 kHz PCM playback.
 */
export class BrowserVoiceAudioIO implements VoiceAudioIO {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptProcessorNode: ScriptProcessorNode | null = null;
  private sinkGainNode: GainNode | null = null;
  private workletBlobUrl: string | null = null;

  private activeSources = new Set<AudioBufferSourceNode>();
  private nextPlaybackTime = 0;
  private isPlaying = false;
  private onPlaybackChange: ((playing: boolean) => void) | null = null;
  private chunkBuffer: number[] = [];

  setPlaybackChangeHandler(handler: (isPlaying: boolean) => void): void {
    this.onPlaybackChange = handler;
  }

  async requestAndPrepare(): Promise<void> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof AudioContext === 'undefined'
    ) {
      const unsupported = new Error('Browser microphone or Web Audio API is unavailable.');
      unsupported.name = 'AudioUnsupportedError';
      throw unsupported;
    }

    // Create/resume AudioContext directly inside user interaction gesture to satisfy autoplay policy.
    const ctx = new AudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      this.audioContext = ctx;
      this.stream = stream;
    } catch (err) {
      await ctx.close().catch(() => undefined);
      throw err;
    }
  }

  async startCapture(onPcmBase64Chunk: (base64Pcm16: string) => void): Promise<void> {
    const ctx = this.audioContext;
    const stream = this.stream;
    if (!ctx || !stream) {
      throw new Error('Audio session not prepared.');
    }

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    this.sourceNode = source;

    // Silent sink node keeps audio graph alive without routing raw mic back to speakers.
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(ctx.destination);
    this.sinkGainNode = silentGain;

    const minBatchSamples = Math.max(512, Math.floor(ctx.sampleRate * 0.04)); // ~40ms chunks

    const handleFloatSamples = (samples: Float32Array) => {
      for (let i = 0; i < samples.length; i++) {
        this.chunkBuffer.push(samples[i]);
      }
      if (this.chunkBuffer.length >= minBatchSamples) {
        const batch = new Float32Array(this.chunkBuffer);
        this.chunkBuffer = [];
        const pcm16 = downsampleFloat32ToInt16Pcm(batch, ctx.sampleRate, VOICE_INPUT_SAMPLE_RATE);
        if (pcm16.length > 0) {
          onPcmBase64Chunk(int16PcmToBase64(pcm16));
        }
      }
    };

    if (ctx.audioWorklet && typeof Blob !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      this.workletBlobUrl = blobUrl;
      await ctx.audioWorklet.addModule(blobUrl);

      const worklet = new AudioWorkletNode(ctx, 'formos-mic-processor');
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (event.data) {
          handleFloatSamples(event.data);
        }
      };
      source.connect(worklet);
      worklet.connect(silentGain);
      this.workletNode = worklet;
    } else {
      const processor = ctx.createScriptProcessor(2048, 1, 1);
      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        const channel = event.inputBuffer.getChannelData(0);
        handleFloatSamples(channel);
      };
      source.connect(processor);
      processor.connect(silentGain);
      this.scriptProcessorNode = processor;
    }
  }

  enqueuePlayback(base64Pcm16: string, sampleRate = VOICE_OUTPUT_SAMPLE_RATE): void {
    const ctx = this.audioContext;
    if (!ctx || ctx.state === 'closed') return;

    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const pcm16 = base64ToInt16Pcm(base64Pcm16);
    if (pcm16.length === 0) return;

    const float32 = pcm16ToFloat32(pcm16);
    const buffer = ctx.createBuffer(1, float32.length, sampleRate);
    buffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const startTime = Math.max(ctx.currentTime + 0.02, this.nextPlaybackTime);
    this.nextPlaybackTime = startTime + buffer.duration;

    this.activeSources.add(source);
    if (!this.isPlaying) {
      this.isPlaying = true;
      this.onPlaybackChange?.(true);
    }

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0 && this.isPlaying) {
        this.isPlaying = false;
        this.onPlaybackChange?.(false);
      }
    };

    source.start(startTime);
  }

  clearPlayback(): void {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already-stopped AudioBufferSourceNode errors.
      }
    }
    this.activeSources.clear();
    this.nextPlaybackTime = 0;
    if (this.isPlaying) {
      this.isPlaying = false;
      this.onPlaybackChange?.(false);
    }
  }

  async stop(): Promise<void> {
    this.clearPlayback();
    this.chunkBuffer = [];

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }

    if (this.scriptProcessorNode) {
      this.scriptProcessorNode.onaudioprocess = null;
      this.scriptProcessorNode.disconnect();
      this.scriptProcessorNode = null;
    }

    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }

    if (this.sinkGainNode) {
      this.sinkGainNode.disconnect();
      this.sinkGainNode = null;
    }

    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      if (ctx.state !== 'closed') {
        await ctx.close().catch(() => undefined);
      }
    }
  }
}
