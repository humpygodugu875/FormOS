import type { CoachingDecisionEvent } from '../../engines/coachingTypes';
import type { RegisteredToolName, ToolExecutionResult } from '../agent/toolSchemas';
import type { WorkoutContext } from '../agent/workoutContext';

export type VoiceConnectionState =
  | 'disconnected'
  | 'requesting_permission'
  | 'connecting'
  | 'connected'
  | 'listening'
  | 'speaking'
  | 'reconnecting'
  | 'error';

export type VoiceErrorCode =
  | 'permission_denied'
  | 'mic_unavailable'
  | 'audio_unsupported'
  | 'connection_failed'
  | 'unexpected_disconnect'
  | 'server_error';

export interface VoiceErrorInfo {
  code: VoiceErrorCode;
  message: string;
}

export interface VoiceTranscriptEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestampIso: string;
  finished?: boolean;
}

export interface IncomingToolCall {
  id: string;
  name: RegisteredToolName;
  args: Record<string, unknown>;
}

export type ServerVoiceMessage =
  | { type: 'status'; state: 'connecting' | 'connected' }
  | { type: 'audio_chunk'; data: string; sampleRate: number }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; finished?: boolean }
  | { type: 'tool_call'; id: string; name: RegisteredToolName; args: Record<string, unknown> }
  | { type: 'tool_cancel'; ids: string[] }
  | { type: 'turn_complete' }
  | { type: 'interrupted' }
  | { type: 'error'; code: string; message: string }
  | { type: 'closed'; reason?: string };

export interface ClientCoachingCue {
  cueId: string;
  eventType: CoachingDecisionEvent['type'];
  category: CoachingDecisionEvent['category'];
  severity: CoachingDecisionEvent['severity'];
  priority: number;
  message: string;
  measuredValue: number | string | null;
  confidence: number | null;
  repNumber: number | null;
  sessionId: string;
  interrupt?: boolean;
}

export type ClientVoiceMessage =
  | { type: 'audio_chunk'; data: string; mimeType: 'audio/pcm;rate=16000' }
  | { type: 'audio_end' }
  | { type: 'workout_context'; context: WorkoutContext }
  | { type: 'coaching_cue'; cue: ClientCoachingCue }
  | { type: 'tool_result'; id: string; name: RegisteredToolName; result: ToolExecutionResult }
  | { type: 'disconnect' };

export const VOICE_INPUT_MIME_TYPE = 'audio/pcm;rate=16000' as const;
export const VOICE_INPUT_SAMPLE_RATE = 16000;
export const VOICE_OUTPUT_SAMPLE_RATE = 24000;
