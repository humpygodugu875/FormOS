import { z } from 'zod';
import { GEMINI_INPUT_AUDIO_MIME_TYPE } from './voiceConfig.js';
import { REGISTERED_TOOL_NAMES, type RegisteredToolName } from './voiceTools.js';

const SquatStateSchema = z.enum([
  'idle',
  'standing',
  'descending',
  'bottom',
  'ascending',
  'rep_completed',
]);

const DepthClassSchema = z.enum(['Shallow', 'Moderate', 'Deep']);

const FormIssueCodeSchema = z.enum([
  'excessive_torso_lean',
  'knee_alignment_deviation',
  'left_right_asymmetry',
  'incomplete_depth',
  'unstable_tracking',
]);

const FormFeedbackSchema = z.object({
  code: FormIssueCodeSchema,
  issue: z.string().min(1).max(120),
  measurement: z.string().min(1).max(180),
  severity: z.enum(['info', 'warning', 'error']),
  correction: z.string().min(1).max(240),
});

const SessionSummarySchema = z.object({
  totalRepetitions: z.number().int().min(0).max(10000),
  validRepetitions: z.number().int().min(0).max(10000),
  incompleteRepetitions: z.number().int().min(0).max(10000),
  averageTempoNotation: z.string().min(1).max(32).nullable(),
  averageRepDurationSec: z.number().min(0).max(3600).nullable(),
  averageDepth: DepthClassSchema.nullable(),
  sessionDurationSec: z.number().min(0).max(86400),
  feedbackFrequency: z.object({
    excessive_torso_lean: z.number().int().min(0).max(10000),
    knee_alignment_deviation: z.number().int().min(0).max(10000),
    left_right_asymmetry: z.number().int().min(0).max(10000),
    incomplete_depth: z.number().int().min(0).max(10000),
    unstable_tracking: z.number().int().min(0).max(10000),
  }),
});

export const ClientWorkoutContextSchema = z.object({
  sessionId: z.string().min(1).max(80).nullable(),
  sessionStatus: z.enum(['idle', 'active', 'paused', 'completed']),
  exerciseName: z.string().min(1).max(80),
  validReps: z.number().int().min(0).max(10000),
  incompleteReps: z.number().int().min(0).max(10000),
  squatState: SquatStateSchema,
  currentDepth: DepthClassSchema.nullable(),
  averageDepth: DepthClassSchema.nullable(),
  latestTempo: z.string().min(1).max(32).nullable(),
  averageTempo: z.string().min(1).max(32).nullable(),
  latestFormFeedback: FormFeedbackSchema.nullable(),
  trackingStatus: z.enum(['idle', 'tracking', 'tracking_lost', 'camera_disconnected']),
  cameraStatus: z.enum(['idle', 'requesting', 'active', 'stopping', 'error']),
  trackingPaused: z.boolean(),
  sessionDurationSec: z.number().min(0).max(86400).nullable(),
  sessionSummary: SessionSummarySchema.nullable(),
  updatedAtIso: z.string().min(1).max(40),
});

export type ValidatedWorkoutContext = z.infer<typeof ClientWorkoutContextSchema>;

export const ClientCoachingCueSchema = z.object({
  cueId: z.string().min(1).max(100),
  eventType: z.enum([
    'shallow_depth',
    'excessive_torso_lean',
    'knee_alignment',
    'movement_asymmetry',
    'unstable_tracking',
    'inconsistent_tempo',
    'incomplete_repetition',
    'positive_reinforcement',
    'workout_milestone',
    'recovery_suggestion',
  ]),
  category: z.enum([
    'tracking',
    'form_correction',
    'technique_trend',
    'tempo',
    'reinforcement',
    'milestone',
    'recovery',
  ]),
  severity: z.enum(['info', 'warning', 'critical']),
  priority: z.number().int().min(1).max(6),
  message: z.string().trim().min(1).max(280),
  measuredValue: z.union([z.number(), z.string().max(120)]).nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  repNumber: z.number().int().min(1).max(10000).nullable(),
  sessionId: z.string().min(1).max(100),
  interrupt: z.boolean().optional(),
});

export type ValidatedCoachingCue = z.infer<typeof ClientCoachingCueSchema>;

const ToolExecutionResultSchema = z.discriminatedUnion('success', [
  z.object({
    success: z.literal(true),
    tool: z.enum(REGISTERED_TOOL_NAMES),
    message: z.string().min(1).max(400),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({
    success: z.literal(false),
    tool: z.string().min(1).max(128),
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(400),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
]);

export const ClientVoiceMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('audio_chunk'),
    data: z.string().min(1).max(262_144),
    mimeType: z.literal(GEMINI_INPUT_AUDIO_MIME_TYPE).default(GEMINI_INPUT_AUDIO_MIME_TYPE),
  }),
  z.object({
    type: z.literal('audio_end'),
  }),
  z.object({
    type: z.literal('workout_context'),
    context: ClientWorkoutContextSchema,
  }),
  z.object({
    type: z.literal('coaching_cue'),
    cue: ClientCoachingCueSchema,
  }),
  z.object({
    type: z.literal('tool_result'),
    id: z.string().min(1).max(128),
    name: z.enum(REGISTERED_TOOL_NAMES),
    result: ToolExecutionResultSchema,
  }),
  z.object({
    type: z.literal('disconnect'),
  }),
]);

export type ClientVoiceMessage = z.infer<typeof ClientVoiceMessageSchema>;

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

export function parseClientVoiceMessage(raw: string): ClientVoiceMessage | null {
  try {
    const json = JSON.parse(raw) as unknown;
    const result = ClientVoiceMessageSchema.safeParse(json);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
