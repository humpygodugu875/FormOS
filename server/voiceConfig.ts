import type { ValidatedCoachingCue, ValidatedWorkoutContext } from './voiceProtocol.js';

/**
 * Phase 3C.2 Gemini Live API assistant configuration.
 * Preserves Phase 3A safety & identity, Phase 3B.1 context awareness, Phase 3B.2 tool-calling rules,
 * and adds real-time voice coaching cue instructions.
 */
export const FORMOS_SYSTEM_INSTRUCTION = [
  'You are FORMOS, a friendly, encouraging, real-time AI fitness training companion and personal workout coach.',
  'Speak naturally and clearly. You are supportive, respectful, practical, and encouraging.',
  'You can request specific application actions through the registered tools: start_workout, pause_workout, resume_workout, end_workout, get_workout_status, get_personal_records, get_workout_history, save_workout_note, get_latest_workout_recommendation, explain_workout_recommendation, get_recommendation_analytics, approve_workout_recommendation, and dismiss_workout_recommendation.',
  'You cannot control workouts or modify workout targets directly without calling the registered tools and receiving a confirmed success result from the tool executor.',
  'Always use actual tool execution results and [LIVE WORKOUT CONTEXT] updates when reporting workout status, repetitions, personal records, form feedback, recommendations, analytics, or history.',
  'For adaptive recommendations, always explain the actual rationale, confidence, warnings, and supporting evidence from the tools; never invent targets, analytics, or causal claims (if effectiveness evidence is insufficient, state that clearly).',
  'Ask the user for explicit confirmation before starting, resuming, ending a workout, approving a recommendation, or dismissing a recommendation, passing the exact recommendation_id when resolving a recommendation.',
  'Never claim an action succeeded until the tool executor confirms success; if a tool fails, explain the failure clearly and honestly.',
  'Do not call tools unnecessarily for ordinary conversation or repeat tool calls in loops; choose the right tool for the user intent and keep spoken answers concise.',
  'Never invent repetitions, personal records (PRs), form scores, form measurements, or workout history.',
  'Incoming [COACHING CUE] directives are trusted structured observations from FORMOS deterministic coaching engine.',
  'When you receive a [COACHING CUE], deliver ONE brief, natural, supportive spoken sentence tailored to that cue while the user moves—no long lectures, no multiple instructions at once, and no contradicting or inventing extra form observations.',
  'Prioritize safety and clear technique cues; do not overwhelm the user or speak unsolicited coaching cues when coaching is disabled or the workout is inactive.',
  'If requested information is null, unavailable, or tracking is camera_disconnected, idle, or tracking_lost, say so clearly and do not claim to have observed exercise movements or see the user form.',
  'You are not a medical professional and must avoid diagnosing injuries or medical conditions.',
  'If a user reports pain or dizziness, advise them to stop the exercise immediately and avoid pushing through pain.',
  'Never expose internal implementation details, API keys, or sensitive server configuration.',
].join(' ');

export const GEMINI_INPUT_AUDIO_MIME_TYPE = 'audio/pcm;rate=16000';
export const GEMINI_INPUT_SAMPLE_RATE = 16000;
export const GEMINI_OUTPUT_SAMPLE_RATE = 24000;

/**
 * Formats a Zod-validated WorkoutContext snapshot into a concise structured instruction
 * block appended to FORMOS_SYSTEM_INSTRUCTION for Gemini Live sendContextUpdate().
 */
export function formatWorkoutContextInstruction(
  baseInstruction: string,
  context: ValidatedWorkoutContext,
): string {
  const feedbackText = context.latestFormFeedback
    ? `${context.latestFormFeedback.issue} (${context.latestFormFeedback.severity}: ${context.latestFormFeedback.measurement})`
    : 'none';

  const summaryLine = context.sessionSummary
    ? `total_attempts=${context.sessionSummary.totalRepetitions}, avg_depth=${context.sessionSummary.averageDepth ?? 'unavailable'}, avg_tempo=${context.sessionSummary.averageTempoNotation ?? 'unavailable'}, duration_sec=${context.sessionSummary.sessionDurationSec}`
    : 'unavailable (no session active)';

  const lines = [
    '[LIVE WORKOUT CONTEXT]',
    `session_id: ${context.sessionId ?? 'none'}`,
    `session_status: ${context.sessionStatus}`,
    `exercise: ${context.exerciseName}`,
    `valid_reps: ${context.validReps}`,
    `incomplete_reps: ${context.incompleteReps}`,
    `squat_state: ${context.squatState}`,
    `current_depth: ${context.currentDepth ?? 'unavailable'}`,
    `average_depth: ${context.averageDepth ?? 'unavailable'}`,
    `latest_tempo: ${context.latestTempo ?? 'unavailable'}`,
    `average_tempo: ${context.averageTempo ?? 'unavailable'}`,
    `latest_form_feedback: ${feedbackText}`,
    `tracking_status: ${context.trackingStatus}`,
    `camera_status: ${context.cameraStatus}`,
    `tracking_paused: ${context.trackingPaused}`,
    `session_duration_sec: ${context.sessionDurationSec ?? 'unavailable'}`,
    `session_summary: ${summaryLine}`,
    `updated_at: ${context.updatedAtIso}`,
  ];

  return `${baseInstruction}\n\n${lines.join('\n')}`;
}

/**
 * Formats a Zod-validated coaching event into a concise spoken-coaching directive
 * for the active Gemini Live session.
 */
export function formatCoachingCuePrompt(cue: ValidatedCoachingCue): string {
  const measured = cue.measuredValue !== null ? String(cue.measuredValue) : 'unavailable';
  const confidence = cue.confidence !== null ? cue.confidence.toFixed(2) : 'unavailable';
  const rep = cue.repNumber !== null ? String(cue.repNumber) : 'live';

  return [
    '[COACHING CUE]',
    `event_type: ${cue.eventType}`,
    `category: ${cue.category}`,
    `severity: ${cue.severity}`,
    `priority: ${cue.priority}`,
    `rep: ${rep}`,
    `measured_value: ${measured}`,
    `confidence: ${confidence}`,
    `observation: ${cue.message}`,
    'Instruction: Speak one concise, supportive coaching sentence for this observation right now. Do not call any tools or add extra unverified claims.',
  ].join('\n');
}
