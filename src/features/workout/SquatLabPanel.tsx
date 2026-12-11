import { useEffect, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  Clock,
  Dumbbell,
  Flag,
  RotateCcw,
} from 'lucide-react';
import { computeSquatSessionSummary } from '../../engines/squatAnalysis';
import type { FormIssueCode, SquatEngineState } from '../../engines/squatTypes';
import {
  defaultWorkoutStorage,
  persistCompletedSquatSession,
} from '../../services/workoutStorage';
import { computeActiveSessionDurationMs } from '../agent/workoutContext';
import { useAppStore } from '../../stores/appStore';

const STATE_BADGE_STYLES: Record<SquatEngineState, string> = {
  idle: 'border-slate-700 bg-slate-800/80 text-slate-300',
  standing: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  descending: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
  bottom: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  ascending: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  rep_completed: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
};

const ISSUE_LABELS: Record<FormIssueCode, string> = {
  excessive_torso_lean: 'Forward torso lean',
  knee_alignment_deviation: 'Knee alignment',
  left_right_asymmetry: 'Left/right asymmetry',
  incomplete_depth: 'Incomplete depth',
  unstable_tracking: 'Unstable tracking',
};

function formatAngle(value: number | null): string {
  return value !== null ? `${Math.round(value)}°` : '—';
}

export function SquatLabPanel() {
  const {
    cameraStatus,
    workout,
    squatSnapshot,
    squatSessionStartedAtMs,
    squatSessionEndedAtMs,
    pausedAtMs,
    pausedAccumulatedMs,
    pauseReason,
    currentSessionNotes,
    lastSavedSessionId,
    workoutSessionId,
    endSquatSession,
    resetSquatSession,
    markSessionSaved,
    addDiagnostic,
  } = useAppStore();

  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [persistError, setPersistError] = useState<string | null>(null);

  function handleEndAndSummarize() {
    const nowMs = Date.now();
    endSquatSession(nowMs);
    const updated = useAppStore.getState();
    const activeDurationMs = computeActiveSessionDurationMs(updated, nowMs) ?? 0;

    const result = persistCompletedSquatSession(
      defaultWorkoutStorage,
      {
        sessionId: updated.workoutSessionId,
        squatSnapshot: updated.squatSnapshot,
        activeDurationMs,
        notes: updated.currentSessionNotes,
        lastSavedSessionId: updated.lastSavedSessionId,
        nowMs,
      },
      (savedId) => markSessionSaved(savedId),
    );

    if (!result.ok) {
      setPersistError(result.message);
      addDiagnostic({
        subsystem: 'storage',
        level: 'error',
        message: result.message,
      });
    } else {
      setPersistError(null);
      if (!result.alreadySaved) {
        addDiagnostic({
          subsystem: 'storage',
          level: 'info',
          message: `Completed session ${result.session.id} saved (${result.summary.validRepetitions} valid reps).`,
        });
      }
    }
  }

  useEffect(() => {
    if (
      squatSessionStartedAtMs === null ||
      squatSessionEndedAtMs !== null ||
      workout.status === 'paused'
    ) {
      return;
    }
    const timer = window.setInterval(() => setNowTickMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [squatSessionStartedAtMs, squatSessionEndedAtMs, workout.status]);

  const sessionDurationMs =
    computeActiveSessionDurationMs(
      { squatSessionStartedAtMs, squatSessionEndedAtMs, pausedAtMs, pausedAccumulatedMs },
      nowTickMs,
    ) ?? 0;

  const summary = computeSquatSessionSummary(squatSnapshot, sessionDurationMs);
  const isEnded = squatSessionEndedAtMs !== null || workout.status === 'completed';

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Dumbbell className="h-4 w-4 text-emerald-400" />
            Squat Intelligence Engine
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Deterministic joint geometry, state transitions, tempo, and explainable form cues
            {squatSnapshot.landmarkSpace ? ` (${squatSnapshot.landmarkSpace})` : ''}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded border border-slate-700 bg-slate-800/80 px-2.5 py-1 font-mono text-xs text-slate-300">
            workout: {workout.status}
            {workout.status === 'paused' && pauseReason ? ` (${pauseReason})` : ''}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-xs ${STATE_BADGE_STYLES[squatSnapshot.state]}`}
          >
            state: {squatSnapshot.state}
            {squatSnapshot.trackingPaused ? ' (paused)' : ''}
          </span>

          <button
            type="button"
            onClick={handleEndAndSummarize}
            disabled={isEnded || squatSessionStartedAtMs === null}
            className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-600/20 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-600/30 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Flag className="h-3.5 w-3.5" />
            {isEnded ? 'Session Ended' : 'End & Summarize'}
          </button>

          <button
            type="button"
            onClick={() => {
              setPersistError(null);
              resetSquatSession(Date.now());
            }}
            className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {isEnded ? 'New Session' : 'Reset Session'}
          </button>
        </div>
      </div>

      {/* Primary KPI row */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
          <p className="text-xs font-medium text-slate-400 uppercase">Valid Repetitions</p>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-4xl font-bold text-emerald-400">
              {squatSnapshot.validReps}
            </span>
            <span className="font-mono text-xs text-slate-400">
              / {squatSnapshot.incompleteReps} incomplete
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
          <p className="text-xs font-medium text-slate-400 uppercase">Knee Angles (L / R)</p>
          <div className="mt-2 flex items-baseline gap-3 font-mono text-2xl font-semibold text-slate-100">
            <span>{formatAngle(squatSnapshot.leftKneeAngleDeg)}</span>
            <span className="text-slate-600">/</span>
            <span>{formatAngle(squatSnapshot.rightKneeAngleDeg)}</span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-slate-400">
            Torso lean: {formatAngle(squatSnapshot.torsoInclinationDeg)}
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
          <p className="text-xs font-medium text-slate-400 uppercase">Estimated Depth</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-sky-300">
            {squatSnapshot.currentDepth ?? '—'}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Single-camera estimate (not clinical goniometry)
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
          <p className="flex items-center gap-1.5 text-xs font-medium text-slate-400 uppercase">
            <Clock className="h-3.5 w-3.5 text-sky-400" />
            Repetition Tempo
          </p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
            {squatSnapshot.latestTempo ? squatSnapshot.latestTempo.notation : '—'}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">
            {squatSnapshot.currentRepElapsedMs > 0
              ? `Active rep: ${(squatSnapshot.currentRepElapsedMs / 1000).toFixed(1)}s`
              : squatSnapshot.latestTempo
                ? `Last: ${(squatSnapshot.latestTempo.totalMs / 1000).toFixed(2)}s (D-P-A)`
                : cameraStatus === 'active'
                  ? 'Stand in frame to calibrate'
                  : 'Start camera to begin'}
          </p>
        </div>
      </div>

      {/* Live Form Feedback + Completed Reps */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <AlertCircle className="h-3.5 w-3.5 text-amber-400" />
            Live Form Feedback
          </h3>
          {squatSnapshot.liveFeedback.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">
              No active form alerts. Perform controlled squats in view of the camera.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {squatSnapshot.liveFeedback.map((item) => (
                <li
                  key={item.id}
                  className={`rounded border px-3 py-2 text-xs ${
                    item.severity === 'error'
                      ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                      : 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{item.issue}</span>
                    <span className="font-mono text-[11px] uppercase">{item.severity}</span>
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] opacity-90">{item.measurement}</p>
                  <p className="mt-1 text-slate-200">{item.correction}</p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            Completed Repetition History
          </h3>
          {squatSnapshot.completedReps.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">No completed repetitions yet.</p>
          ) : (
            <div className="mt-3 max-h-56 overflow-y-auto">
              <table className="w-full text-left font-mono text-xs">
                <thead className="border-b border-slate-800 text-[11px] text-slate-400 uppercase">
                  <tr>
                    <th className="py-1.5 pr-2">#</th>
                    <th className="py-1.5 pr-2">Depth</th>
                    <th className="py-1.5 pr-2">Min Knee</th>
                    <th className="py-1.5 pr-2">Tempo</th>
                    <th className="py-1.5">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {squatSnapshot.completedReps.map((rep) => (
                    <tr key={rep.repNumber}>
                      <td className="py-1.5 pr-2 text-emerald-400">{rep.repNumber}</td>
                      <td className="py-1.5 pr-2">{rep.depth}</td>
                      <td className="py-1.5 pr-2">{rep.minKneeAngleDeg.toFixed(0)}°</td>
                      <td className="py-1.5 pr-2">{rep.tempo.notation}</td>
                      <td className="py-1.5">{(rep.tempo.totalMs / 1000).toFixed(2)}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Session Summary */}
      <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <BarChart3 className="h-3.5 w-3.5 text-sky-400" />
            Workout Session Summary {isEnded ? '(Finalized)' : '(Live In-Memory)'}
          </h3>
          <span className="font-mono text-xs text-slate-400">
            Duration: {summary.sessionDurationSec.toFixed(1)}s
            {workoutSessionId && lastSavedSessionId === workoutSessionId ? ' • Saved' : ''}
          </span>
        </div>

        {persistError && (
          <div className="mt-3 rounded border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            {persistError}
          </div>
        )}

        <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded border border-slate-800/80 bg-slate-900/60 p-2.5">
            <dt className="text-slate-400">Total attempts</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-slate-100">
              {summary.totalRepetitions}
            </dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-900/60 p-2.5">
            <dt className="text-slate-400">Valid reps</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-emerald-300">
              {summary.validRepetitions}
            </dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-900/60 p-2.5">
            <dt className="text-slate-400">Incomplete reps</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-amber-300">
              {summary.incompleteRepetitions}
            </dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-900/60 p-2.5">
            <dt className="text-slate-400">Avg tempo</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-slate-100">
              {summary.averageTempoNotation ?? '—'}
              {summary.averageRepDurationSec !== null
                ? ` (${summary.averageRepDurationSec.toFixed(1)}s)`
                : ''}
            </dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-900/60 p-2.5">
            <dt className="text-slate-400">Avg depth</dt>
            <dd className="mt-1 font-mono text-sm font-semibold text-sky-300">
              {summary.averageDepth ?? '—'}
            </dd>
          </div>
        </dl>

        <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-400">
          {(Object.keys(summary.feedbackFrequency) as FormIssueCode[]).map((code) => (
            <span
              key={code}
              className="rounded border border-slate-800 bg-slate-900/70 px-2 py-1 font-mono"
            >
              {ISSUE_LABELS[code]}: {summary.feedbackFrequency[code]}
            </span>
          ))}
        </div>

        {currentSessionNotes.length > 0 && (
          <div className="mt-3 border-t border-slate-800 pt-2.5">
            <p className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              Session Notes
            </p>
            <ul className="mt-1.5 space-y-1 text-xs text-slate-300">
              {currentSessionNotes.map((note, idx) => (
                <li key={`${idx}-${note.slice(0, 16)}`} className="font-mono text-[11px]">
                  • {note}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
