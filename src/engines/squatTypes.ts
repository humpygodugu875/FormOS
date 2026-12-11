import type { LandmarkSpace } from './poseGeometry';

export type SquatEngineState =
  | 'idle'
  | 'standing'
  | 'descending'
  | 'bottom'
  | 'ascending'
  | 'rep_completed';

export type SquatDepthClass = 'Shallow' | 'Moderate' | 'Deep';

export type FormIssueCode =
  | 'excessive_torso_lean'
  | 'knee_alignment_deviation'
  | 'left_right_asymmetry'
  | 'incomplete_depth'
  | 'unstable_tracking';

export type FormFeedbackSeverity = 'info' | 'warning' | 'error';

export interface FormFeedbackEvent {
  id: string;
  code: FormIssueCode;
  issue: string;
  measurement: string;
  severity: FormFeedbackSeverity;
  correction: string;
  timestampMs: number;
  repNumber?: number;
}

export interface RepTempo {
  descentMs: number;
  bottomPauseMs: number;
  ascentMs: number;
  totalMs: number;
  notation: string;
}

export interface CompletedSquatRep {
  repNumber: number;
  timestampMs: number;
  minKneeAngleDeg: number;
  maxHipDisplacement: number | null;
  depth: SquatDepthClass;
  tempo: RepTempo;
  maxTorsoInclinationDeg: number | null;
  maxAsymmetryDeg: number | null;
  feedbackIssues: FormIssueCode[];
}

export interface SquatConfig {
  minVisibility: number;
  smoothingAlpha: number;
  standingKneeAngleDeg: number;
  descentStartKneeAngleDeg: number;
  requiredBottomKneeAngleDeg: number;
  bottomExitHysteresisDeg: number;
  shallowThresholdDeg: number;
  moderateThresholdDeg: number;
  deepThresholdDeg: number;
  minHipDisplacementForDepth: number;
  minRepDurationMs: number;
  cooldownMs: number;
  temporaryTrackingGraceMs: number;
  standingCalibrationFrames: number;
  maxTorsoInclinationDeg: number;
  maxKneeAsymmetryDeg: number;
  minKneeToAnkleWidthRatio: number;
  maxKneeAnkleOffsetNorm: number;
  feedbackCooldownMs: number;
}

export const DEFAULT_SQUAT_CONFIG: SquatConfig = {
  minVisibility: 0.45,
  smoothingAlpha: 0.35,
  standingKneeAngleDeg: 160,
  descentStartKneeAngleDeg: 150,
  requiredBottomKneeAngleDeg: 120,
  bottomExitHysteresisDeg: 8,
  shallowThresholdDeg: 120,
  moderateThresholdDeg: 105,
  deepThresholdDeg: 85,
  minHipDisplacementForDepth: 0.04,
  minRepDurationMs: 700,
  cooldownMs: 500,
  temporaryTrackingGraceMs: 600,
  standingCalibrationFrames: 3,
  maxTorsoInclinationDeg: 42,
  maxKneeAsymmetryDeg: 15,
  minKneeToAnkleWidthRatio: 0.78,
  maxKneeAnkleOffsetNorm: 0.45,
  feedbackCooldownMs: 2000,
};

export interface SquatLiveSnapshot {
  state: SquatEngineState;
  landmarkSpace: LandmarkSpace | null;
  validReps: number;
  incompleteReps: number;
  totalAttempts: number;
  leftKneeAngleDeg: number | null;
  rightKneeAngleDeg: number | null;
  smoothedKneeAngleDeg: number | null;
  leftHipAngleDeg: number | null;
  rightHipAngleDeg: number | null;
  torsoInclinationDeg: number | null;
  hipDisplacementImage: number | null;
  currentDepth: SquatDepthClass | null;
  currentRepElapsedMs: number;
  latestTempo: RepTempo | null;
  completedReps: CompletedSquatRep[];
  liveFeedback: FormFeedbackEvent[];
  feedbackHistory: FormFeedbackEvent[];
  trackingPaused: boolean;
}

export interface SquatSessionSummary {
  totalRepetitions: number;
  validRepetitions: number;
  incompleteRepetitions: number;
  averageTempoNotation: string | null;
  averageRepDurationSec: number | null;
  averageDepth: SquatDepthClass | null;
  feedbackFrequency: Record<FormIssueCode, number>;
  sessionDurationSec: number;
}
