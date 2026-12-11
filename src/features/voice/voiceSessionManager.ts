import type { ToolExecutionResult } from '../agent/toolSchemas';
import type { WorkoutContext } from '../agent/workoutContext';
import {
  BrowserVoiceAudioIO,
  classifyMicrophoneError,
  type VoiceAudioIO,
} from './voiceAudioClient';
import {
  VOICE_INPUT_MIME_TYPE,
  type ClientCoachingCue,
  type ClientVoiceMessage,
  type IncomingToolCall,
  type ServerVoiceMessage,
  type VoiceConnectionState,
  type VoiceErrorInfo,
  type VoiceTranscriptEntry,
} from './voiceTypes';

export interface VoiceWebSocketLike {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
}

export interface VoiceSessionCallbacks {
  onStateChange: (state: VoiceConnectionState) => void;
  onErrorChange: (error: VoiceErrorInfo | null) => void;
  onTranscriptUpdate: (entries: VoiceTranscriptEntry[]) => void;
  onUserSpeechTurn?: (text: string, finished: boolean) => void;
  onToolCall?: (call: IncomingToolCall) => Promise<ToolExecutionResult> | ToolExecutionResult;
  onToolCancel?: (ids: string[]) => void;
  onDiagnostic?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export interface VoiceSessionDependencies {
  wsUrl?: string;
  createWebSocket?: (url: string) => VoiceWebSocketLike;
  createAudioIO?: () => VoiceAudioIO;
}

const WS_OPEN = 1;

export function buildDefaultVoiceWsUrl(): string {
  if (typeof window === 'undefined') {
    return 'ws://localhost:5173/api/voice/ws';
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/voice/ws`;
}

/**
 * Coordinates single-session microphone access, WebSocket connection lifecycle,
 * audio streaming, playback, transcripts, and serialized tool-call execution.
 */
export class VoiceSessionManager {
  private readonly callbacks: VoiceSessionCallbacks;
  private readonly wsUrl: string;
  private readonly createWebSocket: (url: string) => VoiceWebSocketLike;
  private readonly createAudioIO: () => VoiceAudioIO;

  private state: VoiceConnectionState = 'disconnected';
  private ws: VoiceWebSocketLike | null = null;
  private audioIO: VoiceAudioIO | null = null;
  private transcripts: VoiceTranscriptEntry[] = [];
  private manualDisconnect = false;
  private operationId = 0;
  private transcriptSeq = 0;
  private toolQueue: Promise<void> = Promise.resolve();
  private cancelledToolIds = new Set<string>();

  constructor(callbacks: VoiceSessionCallbacks, deps: VoiceSessionDependencies = {}) {
    this.callbacks = callbacks;
    this.wsUrl = deps.wsUrl ?? buildDefaultVoiceWsUrl();
    this.createWebSocket =
      deps.createWebSocket ?? ((url) => new WebSocket(url) as unknown as VoiceWebSocketLike);
    this.createAudioIO = deps.createAudioIO ?? (() => new BrowserVoiceAudioIO());
  }

  getState(): VoiceConnectionState {
    return this.state;
  }

  getTranscripts(): VoiceTranscriptEntry[] {
    return this.transcripts;
  }

  private setState(next: VoiceConnectionState): void {
    this.state = next;
    this.callbacks.onStateChange(next);
  }

  private setError(error: VoiceErrorInfo | null): void {
    this.callbacks.onErrorChange(error);
  }

  private sendClientMessage(msg: ClientVoiceMessage): void {
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  /**
   * Transmits a validated WorkoutContext snapshot to the backend Live session
   * without opening a new connection or interrupting active audio.
   */
  sendWorkoutContext(context: WorkoutContext): boolean {
    const isConnected =
      this.state === 'connected' ||
      this.state === 'listening' ||
      this.state === 'speaking';
    if (!isConnected || !this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    this.sendClientMessage({ type: 'workout_context', context });
    return true;
  }

  /**
   * Sends a validated discrete coaching cue to the active Gemini Live session.
   */
  sendCoachingCue(cue: ClientCoachingCue): boolean {
    const isConnected =
      this.state === 'connected' ||
      this.state === 'listening' ||
      this.state === 'speaking';
    if (!isConnected || !this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    try {
      this.sendClientMessage({ type: 'coaching_cue', cue });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Stops currently queued browser audio playback cleanly (for critical coaching barge-in).
   */
  interruptAudioPlayback(): void {
    this.audioIO?.clearPlayback();
    if (this.state === 'speaking') {
      this.setState('listening');
    }
  }

  private appendTranscript(role: 'user' | 'assistant', text: string, finished?: boolean): void {
    const trimmed = text.trim();
    if (!trimmed) return;

    const latest = this.transcripts[this.transcripts.length - 1];
    let currentEntry: VoiceTranscriptEntry;

    if (latest && latest.role === role && !latest.finished) {
      const separator =
        latest.text.endsWith(' ') || trimmed.startsWith(' ') ? '' : ' ';
      currentEntry = {
        ...latest,
        text: `${latest.text}${separator}${trimmed}`.trim(),
        finished: finished ?? latest.finished,
      };
      this.transcripts = [...this.transcripts.slice(0, -1), currentEntry];
    } else {
      currentEntry = {
        id: `vt-${++this.transcriptSeq}`,
        role,
        text: trimmed,
        timestampIso: new Date().toISOString(),
        finished,
      };
      this.transcripts = [...this.transcripts, currentEntry].slice(-40);
    }

    this.callbacks.onTranscriptUpdate(this.transcripts);
    if (role === 'user') {
      this.callbacks.onUserSpeechTurn?.(currentEntry.text, Boolean(currentEntry.finished));
    }
  }

  private markLatestTurnFinished(role: 'user' | 'assistant'): void {
    const latest = this.transcripts[this.transcripts.length - 1];
    if (latest && latest.role === role && !latest.finished) {
      const updated = { ...latest, finished: true };
      this.transcripts = [...this.transcripts.slice(0, -1), updated];
      this.callbacks.onTranscriptUpdate(this.transcripts);
      if (role === 'user') {
        this.callbacks.onUserSpeechTurn?.(updated.text, true);
      }
    }
  }

  private enqueueToolCall(call: IncomingToolCall, opId: number): void {
    this.toolQueue = this.toolQueue.then(async () => {
      if (opId !== this.operationId || this.cancelledToolIds.has(call.id)) {
        this.cancelledToolIds.delete(call.id);
        return;
      }

      let result: ToolExecutionResult;
      try {
        if (!this.callbacks.onToolCall) {
          result = {
            success: false,
            tool: call.name,
            code: 'TOOL_EXECUTION_FAILED',
            message: 'No tool executor is registered for this session.',
          };
        } else {
          result = await this.callbacks.onToolCall(call);
        }
      } catch (error) {
        result = {
          success: false,
          tool: call.name,
          code: 'TOOL_EXECUTION_FAILED',
          message: error instanceof Error ? error.message : 'Tool execution failed.',
        };
      }

      if (opId !== this.operationId || this.cancelledToolIds.has(call.id)) {
        this.cancelledToolIds.delete(call.id);
        return;
      }

      this.sendClientMessage({
        type: 'tool_result',
        id: call.id,
        name: call.name,
        result,
      });
    });
  }

  private async cleanupResources(sendDisconnectFrame: boolean): Promise<void> {
    this.cancelledToolIds.clear();
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (sendDisconnectFrame && socket.readyState === WS_OPEN) {
        try {
          socket.send(JSON.stringify({ type: 'disconnect' } satisfies ClientVoiceMessage));
        } catch {
          // Ignore send errors while closing.
        }
      }
      try {
        socket.close(1000, 'Session ended');
      } catch {
        // Ignore close errors.
      }
    }

    const audio = this.audioIO;
    this.audioIO = null;
    if (audio) {
      await audio.stop().catch(() => undefined);
    }
  }

  async connect(options: { isReconnect?: boolean } = {}): Promise<boolean> {
    if (this.state !== 'disconnected' && this.state !== 'error' && !options.isReconnect) {
      this.callbacks.onDiagnostic?.(
        'warn',
        `Ignored duplicate voice connect request while state is "${this.state}".`,
      );
      return false;
    }

    const opId = ++this.operationId;
    this.manualDisconnect = false;
    this.setError(null);
    this.setState(options.isReconnect ? 'reconnecting' : 'requesting_permission');
    this.callbacks.onDiagnostic?.('info', 'Requesting microphone permission for Gemini Live...');

    const audioIO = this.createAudioIO();
    this.audioIO = audioIO;

    try {
      await audioIO.requestAndPrepare();
    } catch (err) {
      await audioIO.stop().catch(() => undefined);
      if (this.audioIO === audioIO) {
        this.audioIO = null;
      }
      if (opId !== this.operationId) {
        return false;
      }
      const classified = classifyMicrophoneError(err);
      this.setError(classified);
      this.setState('error');
      this.callbacks.onDiagnostic?.('error', `Microphone error: ${classified.message}`);
      return false;
    }

    if (opId !== this.operationId) {
      await audioIO.stop().catch(() => undefined);
      if (this.audioIO === audioIO) {
        this.audioIO = null;
      }
      return false;
    }

    audioIO.setPlaybackChangeHandler((isPlaying) => {
      if (opId !== this.operationId) return;
      if (this.state === 'listening' || this.state === 'speaking' || this.state === 'connected') {
        this.setState(isPlaying ? 'speaking' : 'listening');
      }
    });

    this.setState('connecting');
    this.callbacks.onDiagnostic?.('info', 'Connecting to backend Gemini Live WebSocket...');

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };

      const ws = this.createWebSocket(this.wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (opId !== this.operationId) {
          void this.cleanupResources(false);
          finish(false);
        }
      };

      ws.onmessage = async (event) => {
        if (opId !== this.operationId) return;

        let msg: ServerVoiceMessage;
        try {
          msg = JSON.parse(event.data) as ServerVoiceMessage;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'status': {
            if (msg.state === 'connected') {
              this.setState('connected');
              try {
                await audioIO.startCapture((base64Pcm16) => {
                  if (opId !== this.operationId) return;
                  this.sendClientMessage({
                    type: 'audio_chunk',
                    data: base64Pcm16,
                    mimeType: VOICE_INPUT_MIME_TYPE,
                  });
                });
                if (opId !== this.operationId) {
                  finish(false);
                  return;
                }
                this.setState('listening');
                this.callbacks.onDiagnostic?.('info', 'Gemini Live voice session active (listening).');
                finish(true);
              } catch (err) {
                const classified = classifyMicrophoneError(err);
                this.setError(classified);
                this.setState('error');
                await this.cleanupResources(true);
                finish(false);
              }
            }
            break;
          }

          case 'audio_chunk': {
            audioIO.enqueuePlayback(msg.data, msg.sampleRate);
            break;
          }

          case 'transcript': {
            this.appendTranscript(msg.role, msg.text, msg.finished);
            break;
          }

          case 'tool_call': {
            this.enqueueToolCall({ id: msg.id, name: msg.name, args: msg.args }, opId);
            break;
          }

          case 'tool_cancel': {
            for (const id of msg.ids) {
              this.cancelledToolIds.add(id);
            }
            this.callbacks.onToolCancel?.(msg.ids);
            break;
          }

          case 'interrupted': {
            audioIO.clearPlayback();
            this.markLatestTurnFinished('assistant');
            if (this.state === 'speaking') {
              this.setState('listening');
            }
            break;
          }

          case 'turn_complete': {
            this.markLatestTurnFinished('assistant');
            this.markLatestTurnFinished('user');
            break;
          }

          case 'error': {
            this.setError({
              code: 'server_error',
              message: msg.message,
            });
            this.setState('error');
            this.callbacks.onDiagnostic?.('error', `Voice error (${msg.code}): ${msg.message}`);
            await this.cleanupResources(false);
            finish(false);
            break;
          }

          case 'closed': {
            if (!this.manualDisconnect && this.state !== 'error') {
              this.setError({
                code: 'unexpected_disconnect',
                message: msg.reason || 'Gemini Live session closed unexpectedly.',
              });
              this.setState('error');
              this.callbacks.onDiagnostic?.(
                'warn',
                `Voice session closed: ${msg.reason || 'unexpected closure'}.`,
              );
            }
            await this.cleanupResources(false);
            finish(false);
            break;
          }
        }
      };

      ws.onerror = () => {
        if (opId !== this.operationId) return;
        if (this.state !== 'error') {
          this.setError({
            code: 'connection_failed',
            message: 'Unable to connect to the backend voice WebSocket.',
          });
          this.setState('error');
          this.callbacks.onDiagnostic?.('error', 'Voice WebSocket connection error.');
        }
        void this.cleanupResources(false);
        finish(false);
      };

      ws.onclose = (event) => {
        if (opId !== this.operationId) return;
        void this.cleanupResources(false);
        if (!this.manualDisconnect && this.state !== 'error' && this.state !== 'disconnected') {
          this.setError({
            code: 'unexpected_disconnect',
            message: event.reason || 'Voice connection closed unexpectedly.',
          });
          this.setState('error');
          this.callbacks.onDiagnostic?.('warn', 'Voice WebSocket closed unexpectedly.');
        }
        finish(false);
      };
    });
  }

  async reconnect(): Promise<boolean> {
    this.operationId += 1;
    this.manualDisconnect = true;
    await this.cleanupResources(true);
    this.setState('reconnecting');
    return this.connect({ isReconnect: true });
  }

  async disconnect(): Promise<void> {
    this.operationId += 1;
    this.manualDisconnect = true;
    await this.cleanupResources(true);
    this.setError(null);
    this.setState('disconnected');
    this.callbacks.onDiagnostic?.('info', 'Voice session disconnected and audio resources released.');
  }
}
