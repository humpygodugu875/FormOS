import { z } from 'zod';

export const MAX_ANALYSIS_SESSIONS = 100;
export const DEFAULT_RECENT_WINDOW_SIZE = 5;
export const MAX_PROFILE_REQUEST_BYTES = 64 * 1024;

export const DepthClassSchema = z.enum(['Shallow', 'Moderate', 'Deep']);
export type ProfileDepthClass = z.infer<typeof DepthClassSchema>;

export const FormIssueCodeSchema = z.enum([
  'excessive_torso_lean',
  'knee_alignment_deviation',
  'left_right_asymmetry',
  'incomplete_depth',
  'unstable_tracking',
]);
export type ProfileFormIssueCode = z.infer<typeof FormIssueCodeSchema>;

export const TrendDirectionSchema = z.enum([
  'improving',
  'declining',
  'stable',
  'insufficient_data',
]);
export type TrendDirection = z.infer<typeof TrendDirectionSchema>;

export const ConsistencyStatusSchema = z.enum([
  'insufficient_data',
  'consistent',
  'moderate',
  'inconsistent',
]);
export type ConsistencyStatus = z.infer<typeof ConsistencyStatusSchema>;

export const DataCompletenessSchema = z.enum(['empty', 'limited', 'sufficient']);
export type DataCompleteness = z.infer<typeof DataCompletenessSchema>;

export const FeedbackFrequencyInputSchema = z
  .object({
    excessive_torso_lean: z.number().int().min(0).max(100_000).optional(),
    knee_alignment_deviation: z.number().int().min(0).max(100_000).optional(),
    left_right_asymmetry: z.number().int().min(0).max(100_000).optional(),
    incomplete_depth: z.number().int().min(0).max(100_000).optional(),
    unstable_tracking: z.number().int().min(0).max(100_000).optional(),
  })
  .partial();

export const IsoTimestampSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'Must be a valid ISO-8601 timestamp string.',
  });

export const StoredSessionInputSchema = z.object({
  id: z.string().trim().min(1).max(120),
  timestampIso: IsoTimestampSchema,
  workoutType: z.enum(['squat']),
  validReps: z.number().int().min(0).max(100_000),
  incompleteReps: z.number().int().min(0).max(100_000).optional().default(0),
  totalRepetitions: z.number().int().min(0).max(100_000).optional(),
  durationSec: z.number().min(0).max(86_400).nullable().optional(),
  averageTempoNotation: z.string().min(1).max(32).nullable().optional().default(null),
  averageRepDurationSec: z.number().min(0).max(3_600).nullable().optional().default(null),
  averageDepth: DepthClassSchema.nullable().optional().default(null),
  feedbackFrequency: FeedbackFrequencyInputSchema.optional(),
  status: z.enum(['completed']).optional().default('completed'),
  notes: z.array(z.string().max(500)).max(100).optional().default([]),
});

export type StoredSessionInput = z.infer<typeof StoredSessionInputSchema>;

export const TrainingProfileAnalyzeRequestSchema = z.object({
  sessions: z.array(StoredSessionInputSchema).max(MAX_ANALYSIS_SESSIONS),
  recentWindowSize: z.number().int().min(2).max(20).optional().default(DEFAULT_RECENT_WINDOW_SIZE),
  referenceNowIso: IsoTimestampSchema.optional(),
});

export type TrainingProfileAnalyzeRequest = z.infer<typeof TrainingProfileAnalyzeRequestSchema>;

export const TrainingProfileOverviewSchema = z.object({
  totalCompletedWorkouts: z.number().int().min(0),
  totalValidRepetitions: z.number().int().min(0),
  totalIncompleteRepetitions: z.number().int().min(0),
  totalRepetitions: z.number().int().min(0),
  totalDurationSec: z.number().min(0).nullable(),
  averageWorkoutDurationSec: z.number().min(0).nullable(),
  measuredDurationSessions: z.number().int().min(0),
  firstWorkoutAtIso: z.string().nullable(),
  latestWorkoutAtIso: z.string().nullable(),
});
export type TrainingProfileOverview = z.infer<typeof TrainingProfileOverviewSchema>;

export const TrainingFrequencySchema = z.object({
  workoutsLast7Days: z.number().int().min(0),
  workoutsLast14Days: z.number().int().min(0),
  workoutsPerWeekAvg: z.number().min(0).nullable(),
  averageDaysBetweenWorkouts: z.number().min(0).nullable(),
  daysSinceLastWorkout: z.number().min(0).nullable(),
  consistencyStatus: ConsistencyStatusSchema,
  consistencyReason: z.string().min(1),
});
export type TrainingFrequency = z.infer<typeof TrainingFrequencySchema>;

export const ExerciseSummaryEntrySchema = z.object({
  workoutType: z.enum(['squat']),
  sessionsCount: z.number().int().min(0),
  totalValidReps: z.number().int().min(0),
  averageValidReps: z.number().min(0).nullable(),
  bestValidReps: z.number().int().min(0).nullable(),
  averageDepth: DepthClassSchema.nullable(),
  latestSessionAtIso: z.string().nullable(),
});

export const ExerciseHistoryEntrySchema = z.object({
  id: z.string().min(1),
  timestampIso: z.string().min(1),
  workoutType: z.enum(['squat']),
  validReps: z.number().int().min(0),
  incompleteReps: z.number().int().min(0),
  totalRepetitions: z.number().int().min(0),
  durationSec: z.number().min(0).nullable(),
  averageDepth: DepthClassSchema.nullable(),
  averageTempoNotation: z.string().nullable(),
  formIssuesCount: z.number().int().min(0).nullable(),
});

export const ExerciseHistorySchema = z.object({
  exercises: z.array(ExerciseSummaryEntrySchema),
  recentSessions: z.array(ExerciseHistoryEntrySchema),
});
export type ExerciseHistory = z.infer<typeof ExerciseHistorySchema>;

export const PersonalRecordMilestoneSchema = z.object({
  metric: z.enum(['max_repetitions', 'best_squat_depth']),
  value: z.union([z.number(), z.string()]),
  previousValue: z.union([z.number(), z.string()]).nullable(),
  sessionId: z.string().min(1),
  achievedAtIso: z.string().min(1),
});
export type PersonalRecordMilestone = z.infer<typeof PersonalRecordMilestoneSchema>;

export const PersonalRecordProgressionSchema = z.object({
  maxRepetitions: z.object({
    value: z.number().int().min(0).nullable(),
    sessionId: z.string().nullable(),
    achievedAtIso: z.string().nullable(),
  }),
  bestSquatDepth: z.object({
    value: DepthClassSchema.nullable(),
    sessionId: z.string().nullable(),
    achievedAtIso: z.string().nullable(),
  }),
  bestSession: z.object({
    value: z.string().nullable(),
    sessionId: z.string().nullable(),
    achievedAtIso: z.string().nullable(),
  }),
  progression: z.array(PersonalRecordMilestoneSchema),
});
export type PersonalRecordProgression = z.infer<typeof PersonalRecordProgressionSchema>;

export const MetricTrendSchema = z.object({
  direction: TrendDirectionSchema,
  recentAvg: z.number().nullable(),
  baselineAvg: z.number().nullable(),
  delta: z.number().nullable(),
  deltaPct: z.number().nullable(),
  sampleCount: z.number().int().min(0),
  reason: z.string().min(1),
});
export type MetricTrend = z.infer<typeof MetricTrendSchema>;

export const FormQualityTrendSchema = z.object({
  direction: TrendDirectionSchema,
  recentIssueRatePerRep: z.number().min(0).nullable(),
  baselineIssueRatePerRep: z.number().min(0).nullable(),
  delta: z.number().nullable(),
  sampleCount: z.number().int().min(0),
  mostFrequentIssue: FormIssueCodeSchema.nullable(),
  reason: z.string().min(1),
});
export type FormQualityTrend = z.infer<typeof FormQualityTrendSchema>;

export const PerformanceTrendsSchema = z.object({
  repetitionsTrend: MetricTrendSchema,
  depthTrend: MetricTrendSchema,
  formQualityTrend: FormQualityTrendSchema,
  durationTrend: MetricTrendSchema,
});
export type PerformanceTrends = z.infer<typeof PerformanceTrendsSchema>;

export const RecentPerformanceSchema = z.object({
  windowSize: z.number().int().min(1),
  sessionCount: z.number().int().min(0),
  averageValidReps: z.number().min(0).nullable(),
  averageDurationSec: z.number().min(0).nullable(),
  averageDepth: DepthClassSchema.nullable(),
  averageTempoNotation: z.string().nullable(),
  completionRate: z.number().min(0).max(1).nullable(),
});
export type RecentPerformance = z.infer<typeof RecentPerformanceSchema>;

export const TrainingNoteEntrySchema = z.object({
  sessionId: z.string().min(1),
  timestampIso: z.string().min(1),
  workoutType: z.enum(['squat']),
  note: z.string().min(1),
});
export type TrainingNoteEntry = z.infer<typeof TrainingNoteEntrySchema>;

export const TrainingNotesSchema = z.object({
  totalNotes: z.number().int().min(0),
  items: z.array(TrainingNoteEntrySchema),
});
export type TrainingNotes = z.infer<typeof TrainingNotesSchema>;

export const TrainingInsightSchema = z.object({
  id: z.string().min(1),
  category: z.enum([
    'repetitions',
    'consistency',
    'form_quality',
    'depth',
    'personal_record',
    'data_sufficiency',
  ]),
  sentiment: z.enum(['positive', 'neutral', 'attention']),
  message: z.string().min(1),
  supportingData: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  reliable: z.boolean(),
});
export type TrainingInsight = z.infer<typeof TrainingInsightSchema>;

export const TrainingProfileSchema = z.object({
  generatedAtIso: z.string().min(1),
  maxSessionsAnalyzed: z.number().int().positive(),
  analyzedSessionCount: z.number().int().min(0),
  droppedCorruptedCount: z.number().int().min(0),
  dataCompleteness: DataCompletenessSchema,
  overview: TrainingProfileOverviewSchema,
  frequency: TrainingFrequencySchema,
  exerciseHistory: ExerciseHistorySchema,
  personalRecordProgression: PersonalRecordProgressionSchema,
  performanceTrends: PerformanceTrendsSchema,
  recentPerformance: RecentPerformanceSchema,
  trainingNotes: TrainingNotesSchema,
  insights: z.array(TrainingInsightSchema),
});
export type TrainingProfile = z.infer<typeof TrainingProfileSchema>;
