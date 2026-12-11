import { z } from 'zod';

export const REGISTERED_TOOL_NAMES = [
  'start_workout',
  'pause_workout',
  'resume_workout',
  'end_workout',
  'get_workout_status',
  'get_personal_records',
  'get_workout_history',
  'save_workout_note',
  'get_latest_workout_recommendation',
  'explain_workout_recommendation',
  'get_recommendation_analytics',
  'approve_workout_recommendation',
  'dismiss_workout_recommendation',
] as const;

export type RegisteredToolName = (typeof REGISTERED_TOOL_NAMES)[number];

export const ToolArgumentSchemas = {
  start_workout: z.object({
    workout_type: z.enum(['squat']),
    user_confirmed: z.boolean(),
  }),
  pause_workout: z.object({
    reason: z.string().trim().min(1).max(160).optional(),
  }),
  resume_workout: z.object({
    user_confirmed: z.boolean(),
  }),
  end_workout: z.object({
    user_confirmed: z.boolean(),
  }),
  get_workout_status: z.object({}),
  get_personal_records: z.object({
    metric: z.enum(['max_repetitions', 'best_session', 'best_squat_depth']),
  }),
  get_workout_history: z.object({
    limit: z.number().int().min(1).max(20),
  }),
  save_workout_note: z.object({
    note: z.string().trim().min(1).max(300),
    session_id: z.string().trim().min(1).max(100).optional(),
  }),
  get_latest_workout_recommendation: z.object({}),
  explain_workout_recommendation: z.object({
    recommendation_id: z.string().trim().min(1).max(160).optional(),
  }),
  get_recommendation_analytics: z.object({}),
  approve_workout_recommendation: z.object({
    recommendation_id: z.string().trim().min(1).max(160),
    user_confirmed: z.boolean(),
  }),
  dismiss_workout_recommendation: z.object({
    recommendation_id: z.string().trim().min(1).max(160),
    user_confirmed: z.boolean(),
  }),
} as const;

export type ToolArgsMap = {
  [K in RegisteredToolName]: z.infer<(typeof ToolArgumentSchemas)[K]>;
};

export type ToolErrorCode =
  | 'UNKNOWN_TOOL'
  | 'INVALID_ARGUMENTS'
  | 'WORKOUT_NOT_FOUND'
  | 'WORKOUT_ALREADY_ACTIVE'
  | 'WORKOUT_ALREADY_PAUSED'
  | 'WORKOUT_NOT_PAUSED'
  | 'WORKOUT_NOT_ACTIVE'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_EXPIRED'
  | 'SESSION_MISMATCH'
  | 'TRACKING_UNAVAILABLE'
  | 'PERSISTENCE_FAILED'
  | 'TOOL_EXECUTION_FAILED'
  | 'RECOMMENDATION_NOT_FOUND'
  | 'RECOMMENDATION_ALREADY_RESOLVED'
  | 'RECOMMENDATION_SUPERSEDED'
  | 'WORKOUT_ACTIVE_TARGET_LOCKED'
  | 'ANALYTICS_UNAVAILABLE';

export interface ToolExecutionSuccess<TData = Record<string, unknown>> {
  success: true;
  tool: RegisteredToolName;
  message: string;
  data: TData;
}

export interface ToolExecutionFailure {
  success: false;
  tool: string;
  code: ToolErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type ToolExecutionResult<TData = Record<string, unknown>> =
  | ToolExecutionSuccess<TData>
  | ToolExecutionFailure;

export function isRegisteredToolName(name: string): name is RegisteredToolName {
  return (REGISTERED_TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * Validates a tool name and argument object strictly with Zod.
 */
export function validateToolCallArguments(
  name: string,
  rawArgs: unknown,
):
  | { ok: true; tool: RegisteredToolName; args: ToolArgsMap[RegisteredToolName] }
  | { ok: false; error: ToolExecutionFailure } {
  if (!isRegisteredToolName(name)) {
    return {
      ok: false,
      error: {
        success: false,
        tool: name,
        code: 'UNKNOWN_TOOL',
        message: `Tool "${name}" is not registered.`,
      },
    };
  }

  const schema = ToolArgumentSchemas[name];
  const candidate = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  const parsed = schema.safeParse(candidate);

  if (!parsed.success) {
    return {
      ok: false,
      error: {
        success: false,
        tool: name,
        code: 'INVALID_ARGUMENTS',
        message: `Invalid arguments for "${name}": ${parsed.error.issues
          .map((i) => `${i.path.join('.') || 'args'}: ${i.message}`)
          .join('; ')}`,
      },
    };
  }

  return {
    ok: true,
    tool: name,
    args: parsed.data as ToolArgsMap[RegisteredToolName],
  };
}
