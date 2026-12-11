import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  BarChart2,
  Calendar,
  Check,
  Compass,
  FileText,
  History,
  RefreshCw,
  RotateCcw,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  RecommendationAnalytics,
  RecommendationCategory,
  RecommendationStatus,
  StoredRecommendationRecord,
  WorkoutRecommendation,
} from '../../../server/recommendationTypes';
import type {
  ConsistencyStatus,
  TrainingProfile,
  TrendDirection,
} from '../../../server/trainingProfileTypes';
import { defaultRecommendationStorage } from '../../services/recommendationStorage';
import { useAppStore } from '../../stores/appStore';
import {
  approveRecommendationInUI,
  dismissRecommendationInUI,
  fetchRecommendationAnalytics,
  fetchTrainingProfile,
  reconcileRecommendationWithStorage,
} from './trainingProfileClient';

const TREND_BADGE: Record<TrendDirection, string> = {
  improving: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  stable: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  declining: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  insufficient_data: 'border-slate-700 bg-slate-800/80 text-slate-400',
};

const CONSISTENCY_BADGE: Record<ConsistencyStatus, string> = {
  consistent: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  moderate: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  inconsistent: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  insufficient_data: 'border-slate-700 bg-slate-800/80 text-slate-400',
};

const RECOMMENDATION_BADGE: Record<RecommendationCategory, string> = {
  progression: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  maintenance: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  reduced_target: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  recovery_consideration: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
  beginner_starting_point: 'border-slate-700 bg-slate-800/80 text-slate-300',
  insufficient_data: 'border-slate-700 bg-slate-800/80 text-slate-400',
};

const STATUS_BADGE: Record<RecommendationStatus, string> = {
  pending_approval: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  approved: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  dismissed: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  superseded: 'border-slate-700 bg-slate-800/80 text-slate-400',
};

const STATUS_LABEL: Record<RecommendationStatus, string> = {
  pending_approval: 'Pending Approval',
  approved: 'Approved',
  dismissed: 'Dismissed',
  superseded: 'Superseded',
};

function formatDuration(sec: number | null): string {
  if (sec === null) return 'Unavailable';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

function formatDateShort(iso: string | null): string {
  if (!iso) return 'Unavailable';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function formatShortRecId(id: string): string {
  return id.length > 22 ? `${id.slice(0, 19)}…` : id;
}

export interface TrainingProfileViewProps {
  profile: TrainingProfile | null;
  recommendation: StoredRecommendationRecord | WorkoutRecommendation | null;
  storedRecords: StoredRecommendationRecord[];
  analytics: RecommendationAnalytics | null;
  currentTargetReps: number;
  loading: boolean;
  analyticsLoading: boolean;
  error: string | null;
  recommendationError: string | null;
  analyticsError: string | null;
  suppressedDuplicate: boolean;
  onRefresh: () => void;
  onReevaluate: () => void;
  onRetryAnalytics: () => void;
  onApprove: () => void;
  onDismiss: () => void;
}

/**
 * Pure presentational view rendering Phase 3D.1 Training Profile &
 * Phase 3D.2.2 Recommendation Lifecycle, History, and Analytics.
 */
export function TrainingProfileView({
  profile,
  recommendation,
  storedRecords,
  analytics,
  currentTargetReps,
  loading,
  analyticsLoading,
  error,
  recommendationError,
  analyticsError,
  suppressedDuplicate,
  onRefresh,
  onReevaluate,
  onRetryAnalytics,
  onApprove,
  onDismiss,
}: TrainingProfileViewProps) {
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Activity className="h-4 w-4 text-sky-400" />
            Training Profile, Recommendations & Analytics (Phase 3D)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Deterministic training profile, persistent recommendation lifecycle, and decision
            analytics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {profile && (
            <span className="rounded border border-slate-700 bg-slate-800/80 px-2.5 py-1 font-mono text-xs text-slate-300">
              data: {profile.dataCompleteness} ({profile.analyzedSessionCount} sessions)
            </span>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
            {loading ? 'Analyzing...' : 'Refresh Profile'}
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div>
              <p className="font-semibold">Unable to load training profile</p>
              <p className="mt-0.5 text-rose-300/90">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="rounded border border-rose-500/40 bg-rose-900/40 px-2.5 py-1 text-xs font-medium text-rose-100 hover:bg-rose-900/60"
          >
            Retry
          </button>
        </div>
      )}

      {!error && loading && !profile && (
        <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/60 p-6 text-center text-xs text-slate-400">
          Analyzing recorded workout history...
        </div>
      )}

      {!error && profile && profile.overview.totalCompletedWorkouts === 0 && (
        <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/60 p-6 text-center">
          <p className="text-sm font-medium text-slate-200">No Completed Workouts Yet</p>
          <p className="mt-1.5 text-xs text-slate-400">
            More completed workouts are needed before personalized target recommendations become
            meaningful. Complete and save a squat session using &ldquo;End &amp; Summarize&rdquo; or
            voice &ldquo;End my workout&rdquo;.
          </p>
        </div>
      )}

      {/* Recommendation Lifecycle & History (always keeps local records visible even if API fails) */}
      <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-200 uppercase">
              <Compass className="h-3.5 w-3.5 text-sky-400" />
              Recommendation Lifecycle & History
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Conservative deterministic suggestion — explicit approval required before changing
              target repetitions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {recommendation && (
              <>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] ${RECOMMENDATION_BADGE[recommendation.recommendationCategory]}`}
                >
                  {recommendation.recommendationCategory}
                </span>
                <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  confidence: {recommendation.confidence}
                </span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] ${STATUS_BADGE[recommendation.recommendationStatus]}`}
                >
                  {STATUS_LABEL[recommendation.recommendationStatus]}
                </span>
              </>
            )}

            <button
              type="button"
              onClick={onReevaluate}
              disabled={loading || !profile}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3 text-sky-400" />
              Re-evaluate
            </button>
          </div>
        </div>

        {recommendationError && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            <span>{recommendationError}</span>
            <button
              type="button"
              onClick={onReevaluate}
              className="rounded border border-rose-500/40 bg-rose-900/40 px-2 py-0.5 text-[11px]"
            >
              Retry
            </button>
          </div>
        )}

        {suppressedDuplicate && recommendation?.recommendationStatus === 'dismissed' && (
          <p className="mt-3 rounded border border-amber-500/30 bg-amber-950/20 px-3 py-1.5 text-[11px] text-amber-200">
            Previously dismissed for unchanged workout history ({profile?.analyzedSessionCount ?? 0}{' '}
            sessions). Preserved without re-prompting; complete a new workout to generate a fresh
            recommendation.
          </p>
        )}

        {recommendation?.recommendationStatus === 'superseded' && (
          <p className="mt-3 rounded border border-slate-700 bg-slate-900/70 px-3 py-1.5 text-[11px] text-slate-300">
            This recommendation has been superseded by newer training data and cannot be approved or
            dismissed.
          </p>
        )}

        {recommendation && (
          <div className="mt-3 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-slate-800 bg-slate-900/60 p-3">
              <div className="flex flex-wrap items-center gap-5">
                <div>
                  <span className="text-[11px] text-slate-400 uppercase">Current Target</span>
                  <p className="font-mono text-lg font-semibold text-slate-200">
                    {currentTargetReps} reps
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 uppercase">Previous Target</span>
                  <p className="font-mono text-lg font-semibold text-slate-400">
                    {recommendation.previousRepTarget !== null
                      ? `${recommendation.previousRepTarget} reps`
                      : 'Unavailable'}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 uppercase">Suggested Target</span>
                  <p className="font-mono text-lg font-bold text-emerald-400">
                    {recommendation.suggestedRepTarget} reps
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 uppercase">Completeness</span>
                  <p className="font-mono text-xs text-slate-300">
                    {recommendation.dataCompleteness} •{' '}
                    {formatDateShort(recommendation.generatedAtIso)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onApprove}
                  disabled={recommendation.recommendationStatus !== 'pending_approval'}
                  className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-600/20 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-600/30 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  {recommendation.recommendationStatus === 'approved'
                    ? 'Approved & Applied'
                    : 'Approve & Apply Target'}
                </button>

                <button
                  type="button"
                  onClick={onDismiss}
                  disabled={recommendation.recommendationStatus !== 'pending_approval'}
                  className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <X className="h-3.5 w-3.5" />
                  {recommendation.recommendationStatus === 'dismissed' ? 'Dismissed' : 'Dismiss'}
                </button>
              </div>
            </div>

            <p className="text-slate-200">{recommendation.rationale}</p>

            {recommendation.warnings.length > 0 && (
              <ul className="space-y-1">
                {recommendation.warnings.map((warning, idx) => (
                  <li
                    key={`${idx}-${warning.slice(0, 16)}`}
                    className="rounded border border-amber-500/30 bg-amber-950/20 px-2.5 py-1.5 text-[11px] text-amber-200"
                  >
                    {warning}
                  </li>
                ))}
              </ul>
            )}

            <div className="flex flex-wrap gap-1.5">
              {Object.entries(recommendation.supportingEvidence).map(([key, val]) => (
                <span
                  key={key}
                  className="rounded border border-slate-800 bg-slate-900/70 px-2 py-0.5 font-mono text-[11px] text-slate-400"
                >
                  {key}: {val === null ? 'unavailable' : String(val)}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Persisted Recommendation Decision History */}
        <div className="mt-4 border-t border-slate-800/80 pt-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
              Persisted Decision History ({storedRecords.length})
            </h4>
            <span className="font-mono text-[11px] text-slate-500">Newest first (max 100)</span>
          </div>

          {storedRecords.length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              No recommendation history saved yet.
            </p>
          ) : (
            <div className="mt-2 max-h-44 overflow-y-auto">
              <table className="w-full text-left font-mono text-[11px]">
                <thead className="border-b border-slate-800 text-slate-400 uppercase">
                  <tr>
                    <th className="py-1 pr-2">ID</th>
                    <th className="py-1 pr-2">Date</th>
                    <th className="py-1 pr-2">Category</th>
                    <th className="py-1 pr-2">Target</th>
                    <th className="py-1 pr-2">Status</th>
                    <th className="py-1">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-300">
                  {storedRecords.map((rec) => (
                    <tr key={rec.recommendationId}>
                      <td className="py-1 pr-2 text-slate-400" title={rec.recommendationId}>
                        {formatShortRecId(rec.recommendationId)}
                      </td>
                      <td className="py-1 pr-2 text-slate-400">
                        {formatDateShort(rec.generatedAtIso)}
                      </td>
                      <td className="py-1 pr-2">{rec.recommendationCategory}</td>
                      <td className="py-1 pr-2">
                        {rec.previousRepTarget ?? '—'} →{' '}
                        <span className="text-emerald-300">{rec.suggestedRepTarget}</span>
                      </td>
                      <td className="py-1 pr-2">
                        <span
                          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] ${STATUS_BADGE[rec.recommendationStatus]}`}
                        >
                          {STATUS_LABEL[rec.recommendationStatus]}
                        </span>
                      </td>
                      <td className="py-1 text-slate-400">{rec.resolutionSource ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Recommendation Analytics Dashboard */}
      <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-200 uppercase">
              <BarChart2 className="h-3.5 w-3.5 text-sky-400" />
              Recommendation Analytics Dashboard
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Aggregated lifecycle acceptance, dismissal trends, and category breakdown.
            </p>
          </div>
          {analyticsLoading && (
            <span className="font-mono text-[11px] text-sky-300">Updating analytics...</span>
          )}
        </div>

        {analyticsError && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            <span>Analytics unavailable: {analyticsError}</span>
            <button
              type="button"
              onClick={onRetryAnalytics}
              className="rounded border border-rose-500/40 bg-rose-900/40 px-2.5 py-1 text-[11px] font-medium"
            >
              Retry Analytics
            </button>
          </div>
        )}

        {!analytics && !analyticsError && (
          <p className="mt-3 text-xs text-slate-500">
            {analyticsLoading ? 'Computing analytics...' : 'No analytics available yet.'}
          </p>
        )}

        {analytics && (
          <div className="mt-3 space-y-3 text-xs">
            {analytics.totalRecorded === 0 ? (
              <p className="text-slate-500">
                No recommendation history recorded yet. Acceptance and category metrics will appear
                after recommendations are evaluated.
              </p>
            ) : (
              <>
                {analytics.resolvedCount < 3 && (
                  <p className="rounded border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-[11px] text-slate-400">
                    Insufficient resolved decisions ({analytics.resolvedCount}/3): fewer than three
                    explicit approve/dismiss decisions exist, so no user preference is inferred.
                  </p>
                )}

                <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                  <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                    <dt className="text-[11px] text-slate-400">Total</dt>
                    <dd className="mt-0.5 font-mono text-base font-semibold text-slate-100">
                      {analytics.totalRecorded}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                    <dt className="text-[11px] text-slate-400">Approved</dt>
                    <dd className="mt-0.5 font-mono text-base font-semibold text-emerald-300">
                      {analytics.approvedCount}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                    <dt className="text-[11px] text-slate-400">Dismissed</dt>
                    <dd className="mt-0.5 font-mono text-base font-semibold text-amber-300">
                      {analytics.dismissedCount}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                    <dt className="text-[11px] text-slate-400">Pending</dt>
                    <dd className="mt-0.5 font-mono text-base font-semibold text-sky-300">
                      {analytics.pendingCount}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                    <dt className="text-[11px] text-slate-400">Superseded</dt>
                    <dd className="mt-0.5 font-mono text-base font-semibold text-slate-400">
                      {analytics.supersededCount}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                    <dt className="text-[11px] text-slate-400">Acceptance Rate</dt>
                    <dd className="mt-0.5 font-mono text-base font-semibold text-slate-100">
                      {analytics.acceptanceRate !== null
                        ? `${Math.round(analytics.acceptanceRate * 100)}%`
                        : 'Unavailable'}
                    </dd>
                  </div>
                </dl>

                <dl className="grid gap-2 sm:grid-cols-4">
                  <div className="rounded border border-slate-800/80 bg-slate-900/40 p-2">
                    <dt className="text-[11px] text-slate-400">Avg Suggested Target</dt>
                    <dd className="mt-0.5 font-mono text-slate-200">
                      {analytics.averageSuggestedTarget !== null
                        ? `${analytics.averageSuggestedTarget} reps`
                        : 'Unavailable'}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800/80 bg-slate-900/40 p-2">
                    <dt className="text-[11px] text-slate-400">Dismissal Streak</dt>
                    <dd className="mt-0.5 font-mono text-slate-200">
                      {analytics.recentDismissalStreak}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800/80 bg-slate-900/40 p-2">
                    <dt className="text-[11px] text-slate-400">Top Category</dt>
                    <dd className="mt-0.5 font-mono text-slate-200">
                      {analytics.mostFrequentCategory ?? 'Unavailable'}
                    </dd>
                  </div>
                  <div className="rounded border border-slate-800/80 bg-slate-900/40 p-2">
                    <dt className="text-[11px] text-slate-400">Preference Summary</dt>
                    <dd className="mt-0.5 text-[11px] text-slate-300">
                      {analytics.resolvedCount >= 3
                        ? analytics.summary
                        : 'Insufficient decisions for preference inference.'}
                    </dd>
                  </div>
                </dl>

                <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  {analytics.categoryBreakdown.map((cat) => (
                    <div
                      key={cat.category}
                      className="rounded border border-slate-800/80 bg-slate-900/50 p-2 font-mono text-[11px]"
                    >
                      <p className="truncate text-slate-300" title={cat.category}>
                        {cat.category}
                      </p>
                      <p className="mt-1 text-slate-400">
                        n={cat.total} • A:{cat.approved}/D:{cat.dismissed}
                      </p>
                      <p className="text-sky-300">
                        {cat.approvalPct !== null ? `${cat.approvalPct}%` : 'Unavailable'}
                      </p>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {profile && profile.overview.totalCompletedWorkouts > 0 && (
        <div className="mt-4 space-y-4">
          {/* Overview KPIs */}
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <dt className="text-[11px] font-medium text-slate-400 uppercase">Workouts</dt>
              <dd className="mt-1 font-mono text-2xl font-bold text-slate-100">
                {profile.overview.totalCompletedWorkouts}
              </dd>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                Last: {formatDateShort(profile.overview.latestWorkoutAtIso)}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <dt className="text-[11px] font-medium text-slate-400 uppercase">Total Reps</dt>
              <dd className="mt-1 font-mono text-2xl font-bold text-emerald-400">
                {profile.overview.totalValidRepetitions}
              </dd>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                {profile.overview.totalIncompleteRepetitions} incomplete
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <dt className="text-[11px] font-medium text-slate-400 uppercase">Avg Duration</dt>
              <dd className="mt-1 font-mono text-xl font-semibold text-slate-100">
                {formatDuration(profile.overview.averageWorkoutDurationSec)}
              </dd>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                Total: {formatDuration(profile.overview.totalDurationSec)}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <dt className="text-[11px] font-medium text-slate-400 uppercase">Weekly Frequency</dt>
              <dd className="mt-1 font-mono text-xl font-semibold text-sky-300">
                {profile.frequency.workoutsPerWeekAvg !== null
                  ? `${profile.frequency.workoutsPerWeekAvg}/wk`
                  : 'Unavailable'}
              </dd>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                7d: {profile.frequency.workoutsLast7Days} • 14d: {profile.frequency.workoutsLast14Days}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <dt className="text-[11px] font-medium text-slate-400 uppercase">Consistency</dt>
              <dd className="mt-1">
                <span
                  className={`inline-block rounded border px-2 py-0.5 font-mono text-xs ${CONSISTENCY_BADGE[profile.frequency.consistencyStatus]}`}
                >
                  {profile.frequency.consistencyStatus}
                </span>
              </dd>
              <p className="mt-1 font-mono text-[11px] text-slate-500">
                Avg gap:{' '}
                {profile.frequency.averageDaysBetweenWorkouts !== null
                  ? `${profile.frequency.averageDaysBetweenWorkouts}d`
                  : 'Unavailable'}
              </p>
            </div>
          </dl>

          {/* Insights + Trends */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
                <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
                Evidence-Backed Insights
              </h3>
              <ul className="mt-3 space-y-2 text-xs">
                {profile.insights.map((insight) => (
                  <li
                    key={insight.id}
                    className={`rounded border px-3 py-2 ${
                      insight.sentiment === 'positive'
                        ? 'border-emerald-500/30 bg-emerald-950/20 text-emerald-100'
                        : insight.sentiment === 'attention'
                          ? 'border-amber-500/30 bg-amber-950/20 text-amber-100'
                          : 'border-slate-800 bg-slate-900/70 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase opacity-75">
                      <span>{insight.category.replace('_', ' ')}</span>
                      <span>{insight.reliable ? 'measured' : 'insufficient data'}</span>
                    </div>
                    <p className="mt-1">{insight.message}</p>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
                <TrendingDown className="h-3.5 w-3.5 text-sky-400" />
                Performance & Form Quality Trends
              </h3>
              <div className="mt-3 space-y-2.5 text-xs">
                {[
                  {
                    label: 'Repetitions',
                    direction: profile.performanceTrends.repetitionsTrend.direction,
                    reason: profile.performanceTrends.repetitionsTrend.reason,
                  },
                  {
                    label: 'Squat Depth',
                    direction: profile.performanceTrends.depthTrend.direction,
                    reason: profile.performanceTrends.depthTrend.reason,
                  },
                  {
                    label: 'Form Quality',
                    direction: profile.performanceTrends.formQualityTrend.direction,
                    reason: profile.performanceTrends.formQualityTrend.reason,
                  },
                  {
                    label: 'Duration',
                    direction: profile.performanceTrends.durationTrend.direction,
                    reason: profile.performanceTrends.durationTrend.reason,
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="rounded border border-slate-800 bg-slate-900/60 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-200">{item.label}</span>
                      <span
                        className={`rounded border px-2 py-0.5 font-mono text-[11px] ${TREND_BADGE[item.direction]}`}
                      >
                        {item.direction}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">{item.reason}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Personal Records & Progression + Recent Performance */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
                <Award className="h-3.5 w-3.5 text-amber-400" />
                Personal Records & Progression
              </h3>
              <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                  <dt className="text-slate-400">Max Repetitions PR</dt>
                  <dd className="mt-1 font-mono text-sm font-semibold text-amber-300">
                    {profile.personalRecordProgression.maxRepetitions.value !== null
                      ? `${profile.personalRecordProgression.maxRepetitions.value} reps`
                      : 'Unavailable'}
                  </dd>
                </div>
                <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5">
                  <dt className="text-slate-400">Best Squat Depth PR</dt>
                  <dd className="mt-1 font-mono text-sm font-semibold text-sky-300">
                    {profile.personalRecordProgression.bestSquatDepth.value ?? 'Unavailable'}
                  </dd>
                </div>
              </dl>

              {profile.personalRecordProgression.progression.length > 0 && (
                <ul className="mt-3 max-h-36 space-y-1.5 overflow-y-auto text-xs">
                  {profile.personalRecordProgression.progression
                    .slice()
                    .reverse()
                    .map((milestone, idx) => (
                      <li
                        key={`${milestone.sessionId}-${milestone.metric}-${idx}`}
                        className="flex items-center justify-between rounded border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5 font-mono text-[11px] text-slate-300"
                      >
                        <span>
                          {milestone.metric === 'max_repetitions' ? 'Reps PR' : 'Depth PR'}:{' '}
                          <strong className="text-amber-300">{String(milestone.value)}</strong>
                          {milestone.previousValue !== null
                            ? ` (prev ${String(milestone.previousValue)})`
                            : ''}
                        </span>
                        <span className="text-slate-500">
                          {formatDateShort(milestone.achievedAtIso)}
                        </span>
                      </li>
                    ))}
                </ul>
              )}
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
                  <History className="h-3.5 w-3.5 text-sky-400" />
                  Recent Performance & Exercise History
                </h3>
                <span className="font-mono text-[11px] text-slate-400">
                  Last {profile.recentPerformance.sessionCount} sessions
                </span>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 rounded border border-slate-800 bg-slate-900/60 p-2.5 text-xs">
                <div>
                  <span className="text-[11px] text-slate-400">Avg Reps</span>
                  <p className="font-mono font-semibold text-slate-100">
                    {profile.recentPerformance.averageValidReps ?? 'Unavailable'}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400">Avg Depth</span>
                  <p className="font-mono font-semibold text-sky-300">
                    {profile.recentPerformance.averageDepth ?? 'Unavailable'}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400">Avg Tempo</span>
                  <p className="font-mono font-semibold text-slate-100">
                    {profile.recentPerformance.averageTempoNotation ?? 'Unavailable'}
                  </p>
                </div>
              </div>

              <div className="mt-3 max-h-36 overflow-y-auto">
                <table className="w-full text-left font-mono text-[11px]">
                  <thead className="border-b border-slate-800 text-slate-400 uppercase">
                    <tr>
                      <th className="py-1 pr-2">Date</th>
                      <th className="py-1 pr-2">Exercise</th>
                      <th className="py-1 pr-2">Reps</th>
                      <th className="py-1 pr-2">Depth</th>
                      <th className="py-1">Dur</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-slate-300">
                    {profile.exerciseHistory.recentSessions.map((s) => (
                      <tr key={s.id}>
                        <td className="py-1 pr-2 text-slate-400">
                          {formatDateShort(s.timestampIso)}
                        </td>
                        <td className="py-1 pr-2">{s.workoutType}</td>
                        <td className="py-1 pr-2 text-emerald-300">{s.validReps}</td>
                        <td className="py-1 pr-2">{s.averageDepth ?? '—'}</td>
                        <td className="py-1">{formatDuration(s.durationSec)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Saved Training Notes */}
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
                <FileText className="h-3.5 w-3.5 text-sky-400" />
                Saved Training Notes ({profile.trainingNotes.totalNotes})
              </h3>
              <span className="flex items-center gap-1 font-mono text-[11px] text-slate-500">
                <Calendar className="h-3 w-3" />
                {profile.frequency.consistencyReason}
              </span>
            </div>

            {profile.trainingNotes.items.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                No training notes saved yet. Ask FORMOS to save a workout note during or after a
                session.
              </p>
            ) : (
              <ul className="mt-2.5 max-h-32 space-y-1.5 overflow-y-auto text-xs text-slate-300">
                {profile.trainingNotes.items.map((item, idx) => (
                  <li
                    key={`${item.sessionId}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-900/50 px-3 py-1.5"
                  >
                    <span>{item.note}</span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatDateShort(item.timestampIso)} ({item.sessionId.slice(0, 14)})
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function TrainingProfilePanel() {
  const lastSavedSessionId = useAppStore((s) => s.lastSavedSessionId);
  const currentSessionNotesLength = useAppStore((s) => s.currentSessionNotes.length);
  const toolLogs = useAppStore((s) => s.toolLogs);
  const currentTargetReps = useAppStore((s) => s.workout.targetReps);
  const recommendationRevision = useAppStore((s) => s.recommendationRevision);
  const applyApprovedWorkoutTarget = useAppStore((s) => s.applyApprovedWorkoutTarget);
  const bumpRecommendationRevision = useAppStore((s) => s.bumpRecommendationRevision);

  const noteToolSaveCount = useMemo(
    () => toolLogs.filter((l) => l.toolName === 'save_workout_note' && l.success).length,
    [toolLogs],
  );

  const [profile, setProfile] = useState<TrainingProfile | null>(null);
  const [recommendation, setRecommendation] = useState<
    StoredRecommendationRecord | WorkoutRecommendation | null
  >(null);
  const [storedRecords, setStoredRecords] = useState<StoredRecommendationRecord[]>(() =>
    defaultRecommendationStorage.loadRecords(),
  );
  const [analytics, setAnalytics] = useState<RecommendationAnalytics | null>(null);
  const [suppressedDuplicate, setSuppressedDuplicate] = useState(false);

  const [loading, setLoading] = useState<boolean>(true);
  const [analyticsLoading, setAnalyticsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [recommendationError, setRecommendationError] = useState<string | null>(null);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);

  const profileInFlightRef = useRef(false);
  const analyticsControllerRef = useRef<AbortController | null>(null);
  const recommendationRef = useRef(recommendation);
  recommendationRef.current = recommendation;

  const loadAnalytics = useCallback(async (signal?: AbortSignal) => {
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    setStoredRecords(defaultRecommendationStorage.loadRecords());
    try {
      const nextAnalytics = await fetchRecommendationAnalytics({ signal });
      if (!signal?.aborted) {
        setAnalytics(nextAnalytics);
      }
    } catch (err) {
      if (signal?.aborted) return;
      const msg = err instanceof Error ? err.message : 'Unable to load recommendation analytics.';
      setAnalyticsError(msg);
    } finally {
      if (!signal?.aborted) {
        setAnalyticsLoading(false);
      }
    }
  }, []);

  const loadProfileAndRecommendation = useCallback(
    async (options: { forceReevaluate?: boolean; signal?: AbortSignal } = {}) => {
      if (profileInFlightRef.current && !options.signal) {
        return;
      }
      profileInFlightRef.current = true;
      setLoading(true);
      setError(null);
      setRecommendationError(null);

      try {
        const nextProfile = await fetchTrainingProfile({ signal: options.signal });
        if (options.signal?.aborted) return;
        setProfile(nextProfile);

        try {
          const targetReps = useAppStore.getState().workout.targetReps;
          const reconciled = await reconcileRecommendationWithStorage({
            profile: nextProfile,
            currentTargetReps: targetReps,
            signal: options.signal,
            forceReevaluate: options.forceReevaluate,
          });
          if (!options.signal?.aborted) {
            setRecommendation(reconciled.activeRecommendation);
            setStoredRecords(reconciled.records);
            setSuppressedDuplicate(reconciled.suppressedDuplicate);
          }
        } catch (recErr) {
          if (options.signal?.aborted) return;
          setStoredRecords(defaultRecommendationStorage.loadRecords());
          setRecommendationError(
            recErr instanceof Error ? recErr.message : 'Unable to evaluate target recommendation.',
          );
        }

        await loadAnalytics(options.signal);
      } catch (err) {
        if (options.signal?.aborted) return;
        setStoredRecords(defaultRecommendationStorage.loadRecords());
        setError(err instanceof Error ? err.message : 'Failed to load training profile.');
      } finally {
        profileInFlightRef.current = false;
        if (!options.signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [loadAnalytics],
  );

  function handleApproveRecommendation() {
    if (!recommendation) return;
    const res = approveRecommendationInUI({
      recommendation,
      analyzedSessionCount: profile?.analyzedSessionCount ?? 0,
      applyApprovedWorkoutTarget,
    });
    if (!res.ok) {
      setRecommendationError(res.error);
      return;
    }
    setRecommendationError(null);
    setSuppressedDuplicate(false);
    setRecommendation(res.record);
    setStoredRecords(res.records);
  }

  function handleDismissRecommendation() {
    if (!recommendation) return;
    const res = dismissRecommendationInUI({
      recommendation,
      analyzedSessionCount: profile?.analyzedSessionCount ?? 0,
      bumpRecommendationRevision,
    });
    if (!res.ok) {
      setRecommendationError(res.error);
      return;
    }
    setRecommendationError(null);
    setSuppressedDuplicate(false);
    setRecommendation(res.record);
    setStoredRecords(res.records);
  }

  // Re-evaluate profile & recommendations only when completed sessions or notes change.
  useEffect(() => {
    const controller = new AbortController();
    void loadProfileAndRecommendation({ signal: controller.signal });
    return () => controller.abort();
  }, [
    loadProfileAndRecommendation,
    lastSavedSessionId,
    currentSessionNotesLength,
    noteToolSaveCount,
  ]);

  // Immediately synchronize UI & voice recommendation decisions without re-evaluating profile.
  useEffect(() => {
    const latestRecords = defaultRecommendationStorage.loadRecords();
    setStoredRecords(latestRecords);
    const currentRec = recommendationRef.current;
    if (currentRec) {
      const updated = latestRecords.find(
        (r) => r.recommendationId === currentRec.recommendationId,
      );
      if (updated && updated.recommendationStatus !== currentRec.recommendationStatus) {
        setRecommendation(updated);
      }
    }

    if (recommendationRevision > 0) {
      analyticsControllerRef.current?.abort();
      const controller = new AbortController();
      analyticsControllerRef.current = controller;
      void loadAnalytics(controller.signal);
      return () => controller.abort();
    }
    return undefined;
  }, [recommendationRevision, loadAnalytics]);

  return (
    <TrainingProfileView
      profile={profile}
      recommendation={recommendation}
      storedRecords={storedRecords}
      analytics={analytics}
      currentTargetReps={currentTargetReps}
      loading={loading}
      analyticsLoading={analyticsLoading}
      error={error}
      recommendationError={recommendationError}
      analyticsError={analyticsError}
      suppressedDuplicate={suppressedDuplicate}
      onRefresh={() => void loadProfileAndRecommendation()}
      onReevaluate={() => void loadProfileAndRecommendation({ forceReevaluate: true })}
      onRetryAnalytics={() => {
        analyticsControllerRef.current?.abort();
        const controller = new AbortController();
        analyticsControllerRef.current = controller;
        void loadAnalytics(controller.signal);
      }}
      onApprove={handleApproveRecommendation}
      onDismiss={handleDismissRecommendation}
    />
  );
}
