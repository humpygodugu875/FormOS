import { z } from 'zod';
import {
  DataCompletenessSchema,
  IsoTimestampSchema,
  MAX_ANALYSIS_SESSIONS,
  StoredSessionInputSchema,
  TrainingProfileSchema,
} from './trainingProfileTypes.js';

export const RecommendationCategorySchema = z.enum([
  'progression',
  'maintenance',
  'reduced_target',
  'recovery_consideration',
  'beginner_starting_point',
  'insufficient_data',
]);
export type RecommendationCategory = z.infer<typeof RecommendationCategorySchema>;

export const RecommendationStatusSchema = z.enum([
  'pending_approval',
  'approved',
  'dismissed',
  'superseded',
]);
export type RecommendationStatus = z.infer<typeof RecommendationStatusSchema>;

export const ResolutionSourceSchema = z.enum(['ui', 'voice', 'system']);
export type ResolutionSource = z.infer<typeof ResolutionSourceSchema>;

export const MAX_RECOMMENDATION_RECORDS = 100;

export const RecommendationConfidenceSchema = z.enum(['low', 'moderate', 'high']);
export type RecommendationConfidence = z.infer<typeof RecommendationConfidenceSchema>;

export const RecommendationConfigSchema = z
  .object({
    minSessionsForProgression: z.number().int().min(2).max(20).default(3),
    beginnerStartingReps: z.number().int().min(1).max(30).default(8),
    progressionIncrementReps: z.number().int().min(1).max(5).default(1),
    reductionStepReps: z.number().int().min(1).max(10).default(2),
    minSafeRepTarget: z.number().int().min(1).max(20).default(5),
    maxSafeRepTarget: z.number().int().min(5).max(50).default(25),
    highFrequencyWindowDays: z.number().int().min(2).max(30).default(7),
    highFrequencyMaxWorkouts: z.number().int().min(2).max(21).default(5),
    minAverageSessionGapDays: z.number().min(0.25).max(7).default(1.2),
    formRegressionDeltaThreshold: z.number().min(0.05).max(2).default(0.1),
    requiredConfidenceForProgression: z.enum(['moderate', 'high']).default('moderate'),
    requireFormQualityForProgression: z.boolean().default(true),
  })
  .refine((cfg) => cfg.minSafeRepTarget <= cfg.maxSafeRepTarget, {
    message: 'minSafeRepTarget must be less than or equal to maxSafeRepTarget.',
  })
  .refine((cfg) => cfg.beginnerStartingReps <= cfg.maxSafeRepTarget, {
    message: 'beginnerStartingReps must not exceed maxSafeRepTarget.',
  })
  .refine((cfg) => cfg.beginnerStartingReps >= cfg.minSafeRepTarget, {
    message: 'beginnerStartingReps must be at least minSafeRepTarget.',
  });

export type RecommendationConfig = z.infer<typeof RecommendationConfigSchema>;
export type RecommendationConfigInput = z.input<typeof RecommendationConfigSchema>;

export const WorkoutRecommendationSchema = z.object({
  recommendationId: z.string().min(1).max(160),
  generatedAtIso: IsoTimestampSchema,
  workoutType: z.enum(['squat']),
  recommendationCategory: RecommendationCategorySchema,
  suggestedRepTarget: z.number().int().min(1).max(100),
  previousRepTarget: z.number().int().min(1).max(100).nullable(),
  confidence: RecommendationConfidenceSchema,
  dataCompleteness: DataCompletenessSchema,
  rationale: z.string().min(1).max(600),
  supportingEvidence: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
  warnings: z.array(z.string().min(1).max(320)),
  requiresUserApproval: z.literal(true),
  recommendationStatus: RecommendationStatusSchema.default('pending_approval'),
});
export type WorkoutRecommendation = z.infer<typeof WorkoutRecommendationSchema>;

export const RecommendationEvaluateRequestSchema = z.object({
  trainingProfile: TrainingProfileSchema,
  currentTargetReps: z.number().int().min(1).max(100),
  config: RecommendationConfigSchema.optional(),
  referenceNowIso: IsoTimestampSchema.optional(),
});
export type RecommendationEvaluateRequest = z.infer<
  typeof RecommendationEvaluateRequestSchema
>;

export const StoredRecommendationRecordSchema = WorkoutRecommendationSchema.extend({
  analyzedSessionCount: z.number().int().min(0).max(10_000),
  resolvedAtIso: IsoTimestampSchema.nullable().optional().default(null),
  resolutionSource: ResolutionSourceSchema.nullable().optional().default(null),
});
export type StoredRecommendationRecord = z.infer<typeof StoredRecommendationRecordSchema>;

export const CategoryAnalyticsEntrySchema = z.object({
  category: RecommendationCategorySchema,
  total: z.number().int().min(0),
  approved: z.number().int().min(0),
  dismissed: z.number().int().min(0),
  pending: z.number().int().min(0),
  superseded: z.number().int().min(0),
  approvalPct: z.number().min(0).max(100).nullable(),
  averageSuggestedTarget: z.number().min(0).nullable(),
});
export type CategoryAnalyticsEntry = z.infer<typeof CategoryAnalyticsEntrySchema>;

export const TimeWindowAnalyticsSchema = z.object({
  totalEvaluated: z.number().int().min(0),
  approvedCount: z.number().int().min(0),
  dismissedCount: z.number().int().min(0),
  supersededCount: z.number().int().min(0),
  pendingCount: z.number().int().min(0),
  resolvedCount: z.number().int().min(0),
  acceptanceRate: z.number().min(0).max(1).nullable(),
  dismissalRate: z.number().min(0).max(1).nullable(),
});
export type TimeWindowAnalytics = z.infer<typeof TimeWindowAnalyticsSchema>;

export const DecisionTrendSchema = z.object({
  direction: z.enum([
    'increasing_acceptance',
    'increasing_dismissal',
    'stable',
    'insufficient_data',
  ]),
  recentAcceptanceRate: z.number().min(0).max(1).nullable(),
  baselineAcceptanceRate: z.number().min(0).max(1).nullable(),
  reason: z.string().min(1).max(320),
});
export type DecisionTrend = z.infer<typeof DecisionTrendSchema>;

export const RecommendationHistoryEntrySchema = z.object({
  recommendationId: z.string().min(1),
  generatedAtIso: IsoTimestampSchema,
  recommendationCategory: RecommendationCategorySchema,
  suggestedRepTarget: z.number().int().min(1).max(100),
  previousRepTarget: z.number().int().min(1).max(100).nullable(),
  targetDelta: z.number().int().nullable(),
  recommendationStatus: RecommendationStatusSchema,
  resolvedAtIso: IsoTimestampSchema.nullable(),
  resolutionSource: ResolutionSourceSchema.nullable(),
});
export type RecommendationHistoryEntry = z.infer<typeof RecommendationHistoryEntrySchema>;

export const EffectivenessIndicatorSchema = z.object({
  status: z.enum(['available', 'insufficient_evidence']),
  observedApprovedCount: z.number().int().min(0),
  subsequentWorkoutsAnalyzed: z.number().int().min(0),
  approvedTargetMetRate: z.number().min(0).max(1).nullable(),
  averagePostApprovalReps: z.number().min(0).nullable(),
  averagePreApprovalReps: z.number().min(0).nullable(),
  repDeltaAssociation: z.number().nullable(),
  summary: z.string().min(1).max(400),
});
export type EffectivenessIndicator = z.infer<typeof EffectivenessIndicatorSchema>;

export const RecommendationAnalyticsSchema = z.object({
  generatedAtIso: IsoTimestampSchema,
  totalRecorded: z.number().int().min(0),
  droppedInvalidCount: z.number().int().min(0),
  pendingCount: z.number().int().min(0),
  approvedCount: z.number().int().min(0),
  dismissedCount: z.number().int().min(0),
  supersededCount: z.number().int().min(0),
  resolvedCount: z.number().int().min(0),
  acceptanceRate: z.number().min(0).max(1).nullable(),
  dismissalRate: z.number().min(0).max(1).nullable(),
  averageSuggestedTarget: z.number().min(0).nullable(),
  averageTargetDelta: z.number().nullable(),
  mostFrequentCategory: RecommendationCategorySchema.nullable(),
  recentDismissalStreak: z.number().int().min(0),
  latestDecisionAtIso: IsoTimestampSchema.nullable(),
  categoryBreakdown: z.array(CategoryAnalyticsEntrySchema),
  timeWindows: z.object({
    last7Days: TimeWindowAnalyticsSchema,
    last30Days: TimeWindowAnalyticsSchema,
    allTime: TimeWindowAnalyticsSchema,
  }),
  decisionTrend: DecisionTrendSchema,
  effectiveness: EffectivenessIndicatorSchema,
  history: z.array(RecommendationHistoryEntrySchema),
  summary: z.string().min(1).max(400),
});
export type RecommendationAnalytics = z.infer<typeof RecommendationAnalyticsSchema>;

export const RecommendationAnalyticsRequestSchema = z.object({
  records: z.array(StoredRecommendationRecordSchema).max(MAX_RECOMMENDATION_RECORDS),
  sessions: z.array(StoredSessionInputSchema).max(MAX_ANALYSIS_SESSIONS).optional(),
  referenceNowIso: IsoTimestampSchema.optional(),
});
export type RecommendationAnalyticsRequest = z.infer<
  typeof RecommendationAnalyticsRequestSchema
>;

export const RecommendationAnalyticsResponseSchema = RecommendationAnalyticsSchema;
export type RecommendationAnalyticsResponse = RecommendationAnalytics;
