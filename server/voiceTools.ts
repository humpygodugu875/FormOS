import { Type, type FunctionDeclaration } from '@google/genai';
export {
  isRegisteredToolName,
  REGISTERED_TOOL_NAMES,
  ToolArgumentSchemas,
  validateToolCallArguments,
  type RegisteredToolName,
  type ToolArgsMap,
  type ToolErrorCode,
  type ToolExecutionFailure,
  type ToolExecutionResult,
  type ToolExecutionSuccess,
} from '../src/features/agent/toolSchemas.js';

export const FORMOS_FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'start_workout',
    description:
      'Starts a new workout session. Requires explicit user confirmation (user_confirmed=true) and active camera/pose tracking.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        workout_type: {
          type: Type.STRING,
          format: 'enum',
          enum: ['squat'],
          description: 'Supported exercise type to start. Currently only "squat" is supported.',
        },
        user_confirmed: {
          type: Type.BOOLEAN,
          description: 'True only after the user explicitly confirmed starting the workout.',
        },
      },
      required: ['workout_type', 'user_confirmed'],
    },
  },
  {
    name: 'pause_workout',
    description:
      'Pauses the currently active workout while preserving accumulated repetitions and session metrics.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        reason: {
          type: Type.STRING,
          description: 'Optional short reason for pausing (for example, resting or catching breath).',
        },
      },
    },
  },
  {
    name: 'resume_workout',
    description:
      'Resumes an existing paused workout session without resetting counts. Requires explicit user confirmation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        user_confirmed: {
          type: Type.BOOLEAN,
          description: 'True only after the user explicitly confirmed resuming the workout.',
        },
      },
      required: ['user_confirmed'],
    },
  },
  {
    name: 'end_workout',
    description:
      'Ends the active or paused workout, generates its summary, and persists the session. Requires explicit user confirmation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        user_confirmed: {
          type: Type.BOOLEAN,
          description: 'True only after the user explicitly confirmed ending the workout.',
        },
      },
      required: ['user_confirmed'],
    },
  },
  {
    name: 'get_workout_status',
    description:
      'Returns the actual live workout status, session ID, repetition counts, duration, tracking status, and latest squat metrics.',
  },
  {
    name: 'get_personal_records',
    description: 'Retrieves the user actual stored personal records for a supported metric.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        metric: {
          type: Type.STRING,
          format: 'enum',
          enum: ['max_repetitions', 'best_session', 'best_squat_depth'],
          description: 'Personal record metric to query.',
        },
      },
      required: ['metric'],
    },
  },
  {
    name: 'get_workout_history',
    description: 'Retrieves previous completed and saved workout sessions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: {
          type: Type.INTEGER,
          description: 'Maximum number of recent sessions to retrieve (between 1 and 20).',
        },
      },
      required: ['limit'],
    },
  },
  {
    name: 'save_workout_note',
    description:
      'Saves a non-empty note attached to the current workout or an explicitly specified completed session.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        note: {
          type: Type.STRING,
          description: 'Non-empty workout note text (max 300 characters).',
        },
        session_id: {
          type: Type.STRING,
          description: 'Optional target session ID when attaching a note to a specific session.',
        },
      },
      required: ['note'],
    },
  },
  {
    name: 'get_latest_workout_recommendation',
    description:
      'Retrieves the latest pending adaptive workout target recommendation (or latest recorded summary if none is pending) without changing any state.',
  },
  {
    name: 'explain_workout_recommendation',
    description:
      'Explains why a workout target recommendation was generated using its actual recorded rationale, supporting evidence, confidence, and warnings.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        recommendation_id: {
          type: Type.STRING,
          description:
            'Optional exact recommendation ID to explain; defaults to the latest pending or recorded recommendation.',
        },
      },
    },
  },
  {
    name: 'get_recommendation_analytics',
    description:
      'Retrieves validated deterministic analytics over stored recommendation decisions (totals, approval/dismissal rates, category breakdown, recent history, and observational effectiveness limits).',
  },
  {
    name: 'approve_workout_recommendation',
    description:
      'Approves an existing pending recommendation ID and updates the user workout target repetitions cleanly. Requires explicit user confirmation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        recommendation_id: {
          type: Type.STRING,
          description: 'Exact ID of the existing pending recommendation to approve.',
        },
        user_confirmed: {
          type: Type.BOOLEAN,
          description: 'True only after the user explicitly confirmed approving this recommendation.',
        },
      },
      required: ['recommendation_id', 'user_confirmed'],
    },
  },
  {
    name: 'dismiss_workout_recommendation',
    description:
      'Dismisses an existing pending recommendation ID without changing the workout target. Requires explicit user confirmation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        recommendation_id: {
          type: Type.STRING,
          description: 'Exact ID of the existing pending recommendation to dismiss.',
        },
        user_confirmed: {
          type: Type.BOOLEAN,
          description: 'True only after the user explicitly confirmed dismissing this recommendation.',
        },
      },
      required: ['recommendation_id', 'user_confirmed'],
    },
  },
];
