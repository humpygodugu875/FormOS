import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  base64ToInt16Pcm,
  downsampleFloat32ToInt16Pcm,
  int16PcmToBase64,
  pcm16ToFloat32,
} from '../src/features/voice/audioCodec';
import type { VoiceAudioIO } from '../src/features/voice/voiceAudioClient';
import {
  VoiceSessionManager,
  type VoiceWebSocketLike,
} from '../src/features/voice/voiceSessionManager';
import type {
  VoiceConnectionState,
  VoiceErrorInfo,
  VoiceTranscriptEntry,
} from '../src/features/voice/voiceTypes';
import { useAppStore } from '../src/stores/appStore';
import { loadServerEnv } from '../server/env';
import { FORMOS_SYSTEM_INSTRUCTION } from '../server/voiceConfig';
import { parseClientVoiceMessage } from '../server/voiceProtocol';
import { attachVoiceWebSocketServer, VOICE_WS_PATH } from '../server/voiceSocket';

class MockWebSocket implements VoiceWebSocketLike {
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  sent: string[] = [];
  closeCalls = 0;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls += 1;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  emitServerMessage(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }

  emitError(): void {
    this.onerror?.();
  }
}

class MockAudioIO implements VoiceAudioIO {
  prepared = false;
  capturing = false;
  stoppedCount = 0;
  playbackChunks: Array<{ data: string; sampleRate?: number }> = [];
  clearedCount = 0;
  private onChunk: ((base64: string) => void) | null = null;
  private onPlaybackChange: ((playing: boolean) => void) | null = null;
  prepareError: Error | null = null;

  async requestAndPrepare(): Promise<void> {
    if (this.prepareError) {
      throw this.prepareError;
    }
    this.prepared = true;
  }

  async startCapture(onPcmBase64Chunk: (base64Pcm16: string) => void): Promise<void> {
    this.capturing = true;
    this.onChunk = onPcmBase64Chunk;
  }

  enqueuePlayback(base64Pcm16: string, sampleRate?: number): void {
    this.playbackChunks.push({ data: base64Pcm16, sampleRate });
    this.onPlaybackChange?.(true);
  }

  clearPlayback(): void {
    this.clearedCount += 1;
    this.onPlaybackChange?.(false);
  }

  setPlaybackChangeHandler(handler: (isPlaying: boolean) => void): void {
    this.onPlaybackChange = handler;
  }

  async stop(): Promise<void> {
    this.stoppedCount += 1;
    this.capturing = false;
    this.prepared = false;
  }

  emitMicChunk(base64: string): void {
    this.onChunk?.(base64);
  }

  finishPlayback(): void {
    this.onPlaybackChange?.(false);
  }
}

function createHarness(options: { prepareError?: Error } = {}) {
  const states: VoiceConnectionState[] = [];
  const errors: Array<VoiceErrorInfo | null> = [];
  const transcripts: VoiceTranscriptEntry[][] = [];
  const sockets: MockWebSocket[] = [];
  const audioInstances: MockAudioIO[] = [];

  const manager = new VoiceSessionManager(
    {
      onStateChange: (s) => states.push(s),
      onErrorChange: (e) => errors.push(e),
      onTranscriptUpdate: (t) => transcripts.push(t),
    },
    {
      wsUrl: 'ws://localhost:5173/api/voice/ws',
      createWebSocket: () => {
        const ws = new MockWebSocket();
        sockets.push(ws);
        return ws;
      },
      createAudioIO: () => {
        const audio = new MockAudioIO();
        if (options.prepareError) {
          audio.prepareError = options.prepareError;
        }
        audioInstances.push(audio);
        return audio;
      },
    },
  );

  return { manager, states, errors, transcripts, sockets, audioInstances };
}

describe('Phase 3A VoiceSessionManager lifecycle and error handling', () => {
  it('starts in disconnected state in both manager and Zustand store', () => {
    const { manager } = createHarness();
    expect(manager.getState()).toBe('disconnected');
    expect(useAppStore.getState().voiceStatus).toBe('disconnected');
    expect(useAppStore.getState().voiceError).toBeNull();
  });

  it('connects, transitions through listening/speaking, handles transcripts, and cleans up on disconnect', async () => {
    const { manager, states, transcripts, sockets, audioInstances } = createHarness();

    const connectPromise = manager.connect();
    // Wait a microtask for requestAndPrepare() to finish and create WebSocket
    await vi.waitFor(() => expect(sockets).toHaveLength(1));

    const ws = sockets[0];
    const audio = audioInstances[0];
    ws.emitOpen();
    ws.emitServerMessage({ type: 'status', state: 'connected' });

    const ok = await connectPromise;
    expect(ok).toBe(true);
    expect(audio.capturing).toBe(true);
    expect(states).toEqual([
      'requesting_permission',
      'connecting',
      'connected',
      'listening',
    ]);

    // Stream mic PCM chunk -> forwarded to WebSocket
    audio.emitMicChunk('AAAA');
    expect(JSON.parse(ws.sent[0])).toEqual({
      type: 'audio_chunk',
      data: 'AAAA',
      mimeType: 'audio/pcm;rate=16000',
    });

    // Receive user & assistant transcripts + audio playback + speaking state
    ws.emitServerMessage({ type: 'transcript', role: 'user', text: 'Hello', finished: false });
    ws.emitServerMessage({ type: 'transcript', role: 'user', text: 'FORMOS', finished: true });
    ws.emitServerMessage({ type: 'audio_chunk', data: 'BBBB', sampleRate: 24000 });
    expect(manager.getState()).toBe('speaking');
    expect(audio.playbackChunks).toEqual([{ data: 'BBBB', sampleRate: 24000 }]);

    ws.emitServerMessage({ type: 'transcript', role: 'assistant', text: 'Hi there!', finished: false });
    ws.emitServerMessage({ type: 'turn_complete' });
    audio.finishPlayback();
    expect(manager.getState()).toBe('listening');

    const latestTranscript = transcripts[transcripts.length - 1];
    expect(latestTranscript).toHaveLength(2);
    expect(latestTranscript[0].text).toBe('Hello FORMOS');
    expect(latestTranscript[1].text).toBe('Hi there!');
    expect(latestTranscript[1].finished).toBe(true);

    // Barge-in interrupted clears playback
    ws.emitServerMessage({ type: 'interrupted' });
    expect(audio.clearedCount).toBe(1);

    // Disconnect releases WebSocket + audio tracks
    await manager.disconnect();
    expect(manager.getState()).toBe('disconnected');
    expect(ws.closeCalls).toBe(1);
    expect(audio.stoppedCount).toBe(1);
    expect(ws.sent.some((raw) => JSON.parse(raw).type === 'disconnect')).toBe(true);
  });

  it('handles microphone permission denial without opening a WebSocket', async () => {
    const deniedErr = new Error('Permission denied');
    deniedErr.name = 'NotAllowedError';
    const { manager, errors, sockets, audioInstances } = createHarness({
      prepareError: deniedErr,
    });

    const ok = await manager.connect();
    expect(ok).toBe(false);
    expect(manager.getState()).toBe('error');
    expect(sockets).toHaveLength(0);
    expect(audioInstances[0].stoppedCount).toBe(1);
    expect(errors[errors.length - 1]?.code).toBe('permission_denied');
  });

  it('handles server configuration errors and unexpected connection failures cleanly', async () => {
    const { manager, errors, sockets, audioInstances } = createHarness();

    const p1 = manager.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].emitServerMessage({
      type: 'error',
      code: 'missing_api_key',
      message: 'GEMINI_API_KEY is not configured.',
    });
    expect(await p1).toBe(false);
    expect(manager.getState()).toBe('error');
    expect(errors[errors.length - 1]?.code).toBe('server_error');
    expect(audioInstances[0].stoppedCount).toBe(1);

    // Unexpected socket error during reconnect
    const p2 = manager.reconnect();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1].emitError();
    expect(await p2).toBe(false);
    expect(manager.getState()).toBe('error');
    expect(audioInstances[1].stoppedCount).toBeGreaterThanOrEqual(1);
  });

  it('prevents duplicate concurrent connections and cleans up on reconnect', async () => {
    const { manager, sockets, audioInstances } = createHarness();

    const first = manager.connect();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));

    // Duplicate call while connecting must be ignored
    const duplicate = await manager.connect();
    expect(duplicate).toBe(false);
    expect(sockets).toHaveLength(1);

    sockets[0].emitOpen();
    sockets[0].emitServerMessage({ type: 'status', state: 'connected' });
    expect(await first).toBe(true);

    // Duplicate call while listening must be ignored
    expect(await manager.connect()).toBe(false);
    expect(sockets).toHaveLength(1);

    // Explicit reconnect closes first socket/audio cleanly before opening second
    const reconnected = manager.reconnect();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    expect(sockets[0].closeCalls).toBe(1);
    expect(audioInstances[0].stoppedCount).toBe(1);
    sockets[1].emitOpen();
    sockets[1].emitServerMessage({ type: 'status', state: 'connected' });
    expect(await reconnected).toBe(true);
  });
});

describe('Phase 3A PCM audio codec and server protocol validation', () => {
  it('downsamples 48 kHz Float32 audio to 16 kHz Int16 PCM and round-trips base64', () => {
    const input48k = new Float32Array(480);
    for (let i = 0; i < input48k.length; i++) {
      input48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.8;
    }

    const pcm16 = downsampleFloat32ToInt16Pcm(input48k, 48000, 16000);
    expect(pcm16.length).toBe(160);

    const b64 = int16PcmToBase64(pcm16);
    const decoded = base64ToInt16Pcm(b64);
    expect(Array.from(decoded)).toEqual(Array.from(pcm16));

    const float32 = pcm16ToFloat32(decoded);
    expect(float32.length).toBe(160);
    expect(Math.max(...float32)).toBeLessThanOrEqual(1);
    expect(Math.min(...float32)).toBeGreaterThanOrEqual(-1);
  });

  it('validates backend voice WebSocket messages and keeps FORMOS system instruction defined', () => {
    expect(
      parseClientVoiceMessage(
        JSON.stringify({ type: 'audio_chunk', data: 'AAAA', mimeType: 'audio/pcm;rate=16000' }),
      ),
    ).not.toBeNull();
    expect(
      parseClientVoiceMessage(
        JSON.stringify({ type: 'audio_chunk', data: 'AAAA', mimeType: 'audio/webm' }),
      ),
    ).toBeNull();
    expect(parseClientVoiceMessage('not json')).toBeNull();

    expect(FORMOS_SYSTEM_INSTRUCTION).toContain('You are FORMOS');
    expect(FORMOS_SYSTEM_INSTRUCTION).toContain('not a medical professional');
    expect(FORMOS_SYSTEM_INSTRUCTION).toContain('cannot control workouts');
  });

  it('rejects disallowed origins and returns missing_api_key cleanly over /api/voice/ws', async () => {
    const server = createServer();
    const env = loadServerEnv({
      PORT: '8787',
      CLIENT_ORIGIN: 'http://localhost:5173',
      GEMINI_API_KEY: '',
    });
    const wss = attachVoiceWebSocketServer(server, env);

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      // 1. Allowed origin without API key returns structured missing_api_key error
      const payload = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${VOICE_WS_PATH}`, {
          origin: 'http://localhost:5173',
        });
        ws.on('message', (data) => resolve(data.toString()));
        ws.on('error', reject);
      });
      expect(JSON.parse(payload)).toMatchObject({
        type: 'error',
        code: 'missing_api_key',
      });

      // 2. Disallowed origin is rejected at HTTP upgrade (403)
      const rejected = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${VOICE_WS_PATH}`, {
          origin: 'http://evil.example',
        });
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode === 403);
        });
        ws.on('error', () => resolve(true));
      });
      expect(rejected).toBe(true);
    } finally {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
