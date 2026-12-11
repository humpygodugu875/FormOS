import { z } from 'zod';
import type { KneeAnkleAlignment } from './poseGeometry';
import type { SquatLiveSnapshot } from './squatTypes';
import type { TrackingStatus } from '../features/pose/poseMetrics';
import type { WorkoutStatus } from '../types/contracts';

export const COACHING_EVENT_TYPES = [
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
] as const;

export type CoachingEventType = (typeof COACHING_EVENT_TYPES)[number];

export type CoachingCategory =
  | 'tracking'
  | 'form_correction'
  | 'technique_trend'
  | 'tempo'
  | 'reinforcement'
  | 'milestone'
  | 'recovery';

export type CoachingSeverity = 'info' | 'warning' | 'critical';

export type FeedbackFrequency = 'low' | 'balanced' | 'high';

export interface CoachingDecisionEvent {
  readonly id: string;
  readonly type: CoachingEventType;
  readonly category: CoachingCategory;
  readonly severity: CoachingSeverity;
  readonly priority: number;
  readonly timestampMs: number;
  readonly message: string;
  readonly measuredValue: number | string | null;
  readonly confidence: number | null;
  readonly repNumber: number | null;
  readonly sessionId: string;
}

export interface CoachingSessionStats {
  totalEvents: number;
  correctionsCount: number;
  reinforcementsCount: number;
  milestonesCount: number;
  improvementsDetected: number;
  deteriorationsDetected: number;
}

export const CooldownsSchema = z.object({
  shallow_depth: z.number().int().min(0).max(120_000),
  excessive_torso_lean: z.number().int().min(0).max(120_000),
  knee_alignment: z.number().int().min(0).max(120_000),
  movement_asymmetry: z.number().int().min(0).max(120_000),
  unstable_tracking: z.number().int().min(0).max(120_000),
  inconsistent_tempo: z.number().int().min(0).max(120_000),
  incomplete_repetition: z.number().int().min(0).max(120_000),
  positive_reinforcement: z.number().int().min(0).max(120_000),
  workout_milestone: z.number().int().min(0).max(120_000),
  recovery_suggestion: z.number().int().min(0).max(120_000),
});

export const CoachingConfigSchema = z.object({
  enabled: z.boolean(),
  feedbackFrequency: z.enum(['low', 'balanced', 'high']),
  cooldownsMs: CooldownsSchema,
  minConfidence: z.number().min(0).max(1),
  repetitionWindow: z.number().int().min(2).max(10),
  consecutiveShallowThreshold: z.number().int().min(2).max(10),
  improvementThreshold: z.object({
    kneeAngleDeg: z.number().min(1).max(30),
    torsoLeanDeg: z.number().min(1).max(30),
    asymmetryDeg: z.number().min(1).max(30),
    tempoCvDelta: z.number().min(0.01).max(1),
  }),
  deteriorationThreshold: z.object({
    torsoLeanDeg: z.number().min(1).max(30),
    asymmetryDeg: z.number().min(1).max(30),
    incompleteRepsInWindow: z.number().int().min(1).max(10),
  }),
  milestones: z.array(z.number().int().min(1).max(1000)).min(1),
  torsoLeanThresholdDeg: z.number().min(15).max(80),
  asymmetryThresholdDeg: z.number().min(5).max(45),
  minKneeToAnkleWidthRatio: z.number().min(0.3).max(1.2),
  maxKneeAnkleOffsetNorm: z.number().min(0.1).max(1.5),
  tempoInconsistencyCvThreshold: z.number().min(0.05).max(1.5),
});

export type CoachingConfig = z.infer<typeof CoachingConfigSchema>;

export const DEFAULT_COACHING_CONFIG: CoachingConfig = {
  enabled: true,
  feedbackFrequency: 'balanced',
  cooldownsMs: {
    unstable_tracking: 6000,
    excessive_torso_lean: 8000,
    knee_alignment: 8000,
    movement_asymmetry: 8000,
    shallow_depth: 10_000,
    incomplete_repetition: 6000,
    inconsistent_tempo: 12_000,
    positive_reinforcement: 12_000,
    workout_milestone: 0,
    recovery_suggestion: 15_000,
  },
  minConfidence: 0.5,
  repetitionWindow: 3,
  consecutiveShallowThreshold: 2,
  improvementThreshold: {
    kneeAngleDeg: 6,
    torsoLeanDeg: 5,
    asymmetryDeg: 4,
    tempoCvDelta: 0.12,
  },
  deteriorationThreshold: {
    torsoLeanDeg: 6,
    asymmetryDeg: 5,
    incompleteRepsInWindow: 2,
  },
  milestones: [5, 10, 15, 20, 25, 50],
  torsoLeanThresholdDeg: 42,
  asymmetryThresholdDeg: 15,
  minKneeToAnkleWidthRatio: 0.78,
  maxKneeAnkleOffsetNorm: 0.45,
  tempoInconsistencyCvThreshold: 0.3,
};

export interface CoachingEvaluationInput {
  sessionId: string | null;
  workoutStatus: WorkoutStatus;
  timestampMs: number;
  squatSnapshot: SquatLiveSnapshot;
  trackingStatus: TrackingStatus | 'camera_disconnected';
  confidence: number | null;
  kneeAlignment?: KneeAnkleAlignment | null;
}

export interface CoachingTrendSummary {
  improvedMetric: 'depth' | 'torso_lean' | 'asymmetry' | 'tempo_consistency' | null;
  deteriorated: boolean;
  deteriorationReason: string | null;
}
