export type WorkoutStatus =
  | 'idle'
  | 'planning'
  | 'ready'
  | 'active'
  | 'paused'
  | 'resting'
  | 'completed'
  | 'cancelled';

export interface PoseLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PoseFrame {
  timestampMs: number;
  landmarks: PoseLandmark[];
  worldLandmarks?: PoseLandmark[];
  trackingOk: boolean;
  inferenceMs: number;
  fps: number;
}

export type SquatPhase =
  | 'not_ready'
  | 'standing'
  | 'descending'
  | 'lowered'
  | 'ascending'
  | 'completed'
  | 'tracking_lost';

export interface ExerciseEvent {
  id: string;
  exerciseId: string;
  type: 'phase_change' | 'rep_completed' | 'tracking_lost' | 'calibrated';
  phase: SquatPhase;
  timestampMs: number;
  repNumber?: number;
  durationMs?: number;
}

export interface MovementMetrics {
  exerciseId: string;
  kneeAngleDeg: number | null;
  minKneeAngleDeg: number | null;
  repCount: number;
  lastRepDurationMs: number | null;
  recentRepDurationsMs: number[];
  tempoStdDevMs: number | null;
  trackingConfidence: number;
}

export interface WorkoutState {
  status: WorkoutStatus;
  exerciseId: string;
  currentSet: number;
  targetReps: number;
  completedReps: number;
  restRemainingSeconds: number;
  startedAtIso: string | null;
  elapsedSeconds: number;
}

export interface CoachingEvent {
  id: string;
  timestampIso: string;
  category: 'cue' | 'adaptation' | 'safety' | 'verification';
  message: string;
  verifiedOutcome?: 'improved' | 'unchanged' | 'worsened' | 'insufficient_data';
}

export interface VoiceCommand {
  id: string;
  timestampIso: string;
  source: 'voice' | 'text';
  transcript: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  timestampIso: string;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  ok: boolean;
  data?: unknown;
  error?: string;
  executedAtIso: string;
}

export interface UserProfile {
  name: string;
  goals: string[];
  experienceLevel: 'beginner' | 'intermediate' | 'advanced';
  equipment: string[];
  preferredDurationMinutes: number;
  coachingStyle: 'concise' | 'detailed';
  limitations?: string;
}

export interface WorkoutSession {
  id: string;
  timestampIso: string;
  exerciseId: string;
  sets: number;
  validatedReps: number;
  durationSeconds: number;
  avgTempoMs: number | null;
  tempoStdDevMs: number | null;
  exertionRpe?: number;
  status: 'completed' | 'cancelled';
  notes?: string;
}

export interface PersonalRecord {
  exerciseId: string;
  recordType: 'max_reps_set' | 'max_reps_session' | 'longest_duration_sec';
  value: number;
  achievedAtIso: string;
  sessionId: string;
}

export interface DiagnosticEvent {
  id: string;
  timestampIso: string;
  subsystem: 'environment' | 'server' | 'camera' | 'pose' | 'voice' | 'tools' | 'storage';
  level: 'info' | 'warn' | 'error';
  message: string;
}
