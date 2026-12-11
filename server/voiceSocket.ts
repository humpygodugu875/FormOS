import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  GoogleGenAI,
  Modality,
  type LiveCallbacks,
  type LiveConnectConfig,
  type LiveServerMessage,
  type LiveSendClientContentParameters,
  type LiveSendRealtimeInputParameters,
  type LiveSendToolResponseParameters,
  type LiveClientContextUpdate,
} from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import type { ServerEnv } from './env.js';
import {
  FORMOS_SYSTEM_INSTRUCTION,
  formatCoachingCuePrompt,
  formatWorkoutContextInstruction,
  GEMINI_OUTPUT_SAMPLE_RATE,
} from './voiceConfig.js';
import { parseClientVoiceMessage, type ServerVoiceMessage } from './voiceProtocol.js';
import {
  FORMOS_FUNCTION_DECLARATIONS,
  validateToolCallArguments,
  type RegisteredToolName,
} from './voiceTools.js';

export const VOICE_WS_PATH = '/api/voice/ws';
const TOOL_CALL_TIMEOUT_MS = 8000;

export interface LiveSessionLike {
  sendRealtimeInput: (params: LiveSendRealtimeInputParameters) => void;
  sendClientContent: (params: LiveSendClientContentParameters) => void;
  sendToolResponse: (params: LiveSendToolResponseParameters) => void;
  sendContextUpdate: (params: LiveClientContextUpdate) => void;
  close: () => void;
}

export type LiveSessionConnector = (params: {
  model: string;
  config: LiveConnectConfig;
  callbacks: LiveCallbacks;
}) => Promise<LiveSessionLike>;

export interface VoiceSocketDependencies {
  connectLive?: LiveSessionConnector;
  toolCallTimeoutMs?: number;
}

interface PendingToolCallEntry {
  name: RegisteredToolName;
  timer: NodeJS.Timeout;
}

function sendJson(ws: WebSocket, payload: ServerVoiceMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function isAllowedOrigin(req: IncomingMessage, expectedOrigin: string): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    return false;
  }
  return origin === expectedOrigin;
}

/**
 * Attaches the backend-managed Gemini Live API WebSocket proxy to the existing HTTP server.
 * Registers the 8 FORMOS tools, validates arguments/results, and keeps GEMINI_API_KEY server-side.
 */
export function attachVoiceWebSocketServer(
  httpServer: HttpServer,
  env: ServerEnv,
  deps: VoiceSocketDependencies = {},
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });
  const toolTimeoutMs = deps.toolCallTimeoutMs ?? TOOL_CALL_TIMEOUT_MS;

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const requestUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (requestUrl.pathname !== VOICE_WS_PATH) {
      socket.destroy();
      return;
    }

    if (!isAllowedOrigin(req, env.CLIENT_ORIGIN)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (clientWs: WebSocket) => {
    if (env.GEMINI_API_KEY.trim().length === 0) {
      sendJson(clientWs, {
        type: 'error',
        code: 'missing_api_key',
        message:
          'GEMINI_API_KEY is not configured on the server. Add it to .env and restart dev:server.',
      });
      clientWs.close(1008, 'Missing Gemini API key');
      return;
    }

    let closedByClient = false;
    let sentConnected = false;
    let geminiSession: LiveSessionLike | null = null;
    let pendingContextInstruction: string | null = null;
    let lastSentContextInstruction: string | null = null;
    const pendingToolCalls = new Map<string, PendingToolCallEntry>();

    const clearPendingToolCalls = () => {
      for (const entry of pendingToolCalls.values()) {
        clearTimeout(entry.timer);
      }
      pendingToolCalls.clear();
    };

    const cleanupGemini = () => {
      clearPendingToolCalls();
      if (geminiSession) {
        try {
          geminiSession.close();
        } catch {
          // Ignore close errors on already-terminated sessions.
        }
        geminiSession = null;
      }
    };

    sendJson(clientWs, { type: 'status', state: 'connecting' });

    const connectLive: LiveSessionConnector =
      deps.connectLive ??
      ((params) => {
        const ai = new GoogleGenAI({
          apiKey: env.GEMINI_API_KEY,
          httpOptions: { apiVersion: 'v1beta' },
        });
        return ai.live.connect(params);
      });

    connectLive({
      model: env.GEMINI_LIVE_MODEL,
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: env.GEMINI_LIVE_VOICE,
            },
          },
        },
        systemInstruction: FORMOS_SYSTEM_INSTRUCTION,
        tools: [{ functionDeclarations: FORMOS_FUNCTION_DECLARATIONS }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          if (closedByClient) return;

          if (message.setupComplete && !sentConnected) {
            sentConnected = true;
            sendJson(clientWs, { type: 'status', state: 'connected' });
          }

          if (message.toolCallCancellation?.ids && message.toolCallCancellation.ids.length > 0) {
            const cancelledIds: string[] = [];
            for (const id of message.toolCallCancellation.ids) {
              const pending = pendingToolCalls.get(id);
              if (pending) {
                clearTimeout(pending.timer);
                pendingToolCalls.delete(id);
                cancelledIds.push(id);
              }
            }
            if (cancelledIds.length > 0) {
              sendJson(clientWs, { type: 'tool_cancel', ids: cancelledIds });
            }
          }

          if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
            for (const fnCall of message.toolCall.functionCalls) {
              const callId = fnCall.id || randomUUID();
              const rawName = fnCall.name ?? '';
              const validated = validateToolCallArguments(rawName, fnCall.args);

              if (!validated.ok) {
                geminiSession?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callId,
                      name: rawName || 'unknown',
                      response: { error: validated.error },
                    },
                  ],
                });
                continue;
              }

              const timer = setTimeout(() => {
                const stillPending = pendingToolCalls.get(callId);
                if (!stillPending) return;
                pendingToolCalls.delete(callId);
                geminiSession?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callId,
                      name: stillPending.name,
                      response: {
                        error: {
                          success: false,
                          tool: stillPending.name,
                          code: 'TOOL_EXECUTION_FAILED',
                          message: 'Action timed out waiting for the application response.',
                        },
                      },
                    },
                  ],
                });
              }, toolTimeoutMs);

              pendingToolCalls.set(callId, { name: validated.tool, timer });
              sendJson(clientWs, {
                type: 'tool_call',
                id: callId,
                name: validated.tool,
                args: validated.args as Record<string, unknown>,
              });
            }
          }

          const serverContent = message.serverContent;
          if (!serverContent) return;

          if (serverContent.interrupted) {
            sendJson(clientWs, { type: 'interrupted' });
          }

          if (serverContent.modelTurn?.parts) {
            for (const part of serverContent.modelTurn.parts) {
              if (part.inlineData?.data) {
                sendJson(clientWs, {
                  type: 'audio_chunk',
                  data: part.inlineData.data,
                  sampleRate: GEMINI_OUTPUT_SAMPLE_RATE,
                });
              }
            }
          }

          if (serverContent.inputTranscription?.text) {
            sendJson(clientWs, {
              type: 'transcript',
              role: 'user',
              text: serverContent.inputTranscription.text,
              finished: serverContent.inputTranscription.finished,
            });
          }

          if (serverContent.outputTranscription?.text) {
            sendJson(clientWs, {
              type: 'transcript',
              role: 'assistant',
              text: serverContent.outputTranscription.text,
              finished: serverContent.outputTranscription.finished,
            });
          }

          if (serverContent.turnComplete) {
            sendJson(clientWs, { type: 'turn_complete' });
          }
        },
        onerror: (err: ErrorEvent) => {
          if (closedByClient) return;
          const detail = err.message || 'Upstream Gemini Live session error.';
          sendJson(clientWs, {
            type: 'error',
            code: 'gemini_live_error',
            message: detail,
          });
        },
        onclose: (event: CloseEvent) => {
          clearPendingToolCalls();
          geminiSession = null;
          if (closedByClient) return;
          sendJson(clientWs, {
            type: 'closed',
            reason: event.reason || 'Gemini Live session closed.',
          });
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.close(1000, 'Upstream closed');
          }
        },
      },
    })
      .then((session) => {
        if (closedByClient || clientWs.readyState !== WebSocket.OPEN) {
          session.close();
          return;
        }
        geminiSession = session;
        if (pendingContextInstruction && pendingContextInstruction !== lastSentContextInstruction) {
          lastSentContextInstruction = pendingContextInstruction;
          session.sendContextUpdate({ systemInstruction: pendingContextInstruction });
          pendingContextInstruction = null;
        }
        if (!sentConnected) {
          sentConnected = true;
          sendJson(clientWs, { type: 'status', state: 'connected' });
        }
      })
      .catch((error: unknown) => {
        if (closedByClient) return;
        const message =
          error instanceof Error ? error.message : 'Failed to connect to Gemini Live API.';
        sendJson(clientWs, {
          type: 'error',
          code: 'gemini_connect_failed',
          message,
        });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1011, 'Upstream connection failed');
        }
      });

    clientWs.on('message', (rawData) => {
      const parsed = parseClientVoiceMessage(rawData.toString());
      if (!parsed) {
        sendJson(clientWs, {
          type: 'error',
          code: 'invalid_message',
          message: 'Unsupported or malformed voice message.',
        });
        return;
      }

      if (parsed.type === 'disconnect') {
        closedByClient = true;
        cleanupGemini();
        clientWs.close(1000, 'Client disconnected');
        return;
      }

      if (parsed.type === 'workout_context') {
        const nextInstruction = formatWorkoutContextInstruction(
          FORMOS_SYSTEM_INSTRUCTION,
          parsed.context,
        );
        if (nextInstruction === lastSentContextInstruction) {
          return;
        }
        if (!geminiSession) {
          pendingContextInstruction = nextInstruction;
          return;
        }
        lastSentContextInstruction = nextInstruction;
        geminiSession.sendContextUpdate({ systemInstruction: nextInstruction });
        return;
      }

      if (!geminiSession) {
        return;
      }

      if (parsed.type === 'coaching_cue') {
        const prompt = formatCoachingCuePrompt(parsed.cue);
        try {
          geminiSession.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: prompt }] }],
            turnComplete: true,
          });
        } catch (error) {
          const detail =
            error instanceof Error ? error.message : 'Failed to deliver coaching cue to Gemini.';
          sendJson(clientWs, {
            type: 'error',
            code: 'coaching_delivery_failed',
            message: detail,
          });
        }
        return;
      }

      if (parsed.type === 'tool_result') {
        const pending = pendingToolCalls.get(parsed.id);
        if (!pending || pending.name !== parsed.name) {
          sendJson(clientWs, {
            type: 'error',
            code: 'invalid_tool_result',
            message: 'Ignored stale, duplicate, or mismatched tool result.',
          });
          return;
        }
        clearTimeout(pending.timer);
        pendingToolCalls.delete(parsed.id);
        geminiSession.sendToolResponse({
          functionResponses: [
            {
              id: parsed.id,
              name: parsed.name,
              response: parsed.result.success
                ? { output: parsed.result }
                : { error: parsed.result },
            },
          ],
        });
        return;
      }

      if (parsed.type === 'audio_chunk') {
        geminiSession.sendRealtimeInput({
          audio: {
            data: parsed.data,
            mimeType: parsed.mimeType,
          },
        });
      } else if (parsed.type === 'audio_end') {
        geminiSession.sendRealtimeInput({ audioStreamEnd: true });
      }
    });

    clientWs.on('close', () => {
      closedByClient = true;
      cleanupGemini();
    });

    clientWs.on('error', () => {
      closedByClient = true;
      cleanupGemini();
    });
  });

  return wss;
}
