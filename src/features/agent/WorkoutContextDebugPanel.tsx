import { useState } from 'react';
import { ChevronDown, ChevronRight, Radio } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { extractWorkoutContext } from './workoutContext';

/**
 * Restrained developer-only panel for inspecting the live WorkoutContext
 * and verifying what context snapshot was last transmitted to Gemini Live.
 */
export function WorkoutContextDebugPanel() {
  const [expanded, setExpanded] = useState(true);

  const workout = useAppStore((s) => s.workout);
  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const trackingStatus = useAppStore((s) => s.poseTelemetry.trackingStatus);
  const squatSnapshot = useAppStore((s) => s.squatSnapshot);
  const squatSessionStartedAtMs = useAppStore((s) => s.squatSessionStartedAtMs);
  const squatSessionEndedAtMs = useAppStore((s) => s.squatSessionEndedAtMs);
  const squatSessionEpoch = useAppStore((s) => s.squatSessionEpoch);
  const lastPublished = useAppStore((s) => s.lastPublishedWorkoutContext);
  const lastPublishedAtIso = useAppStore((s) => s.lastContextPublishedAtIso);

  const liveContext = extractWorkoutContext({
    workout,
    cameraStatus,
    poseTelemetry: { trackingStatus },
    squatSnapshot,
    squatSessionStartedAtMs,
    squatSessionEndedAtMs,
    squatSessionEpoch,
  });

  const shown = lastPublished ?? liveContext;

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/50 p-4">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between text-left"
      >
        <span className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-300 uppercase">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
          )}
          <Radio className="h-3.5 w-3.5 text-sky-400" />
          Developer Context Debug Panel
        </span>
        <span className="font-mono text-[11px] text-slate-400">
          {lastPublishedAtIso
            ? `Last pushed: ${new Date(lastPublishedAtIso).toLocaleTimeString()}`
            : 'Live preview (voice disconnected)'}
        </span>
      </button>

      {expanded && (
        <dl className="mt-3 grid gap-2.5 border-t border-slate-800 pt-3 text-xs sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <dt className="text-slate-400">Session status</dt>
            <dd className="mt-0.5 font-mono text-slate-200">{shown.sessionStatus}</dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <dt className="text-slate-400">Exercise</dt>
            <dd className="mt-0.5 font-mono text-slate-200">{shown.exerciseName}</dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <dt className="text-slate-400">Valid / Incomplete</dt>
            <dd className="mt-0.5 font-mono text-slate-200">
              {shown.validReps} / {shown.incompleteReps}
            </dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <dt className="text-slate-400">Squat state</dt>
            <dd className="mt-0.5 font-mono text-slate-200">{shown.squatState}</dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <dt className="text-slate-400">Tracking status</dt>
            <dd className="mt-0.5 font-mono text-slate-200">{shown.trackingStatus}</dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <dt className="text-slate-400">Depth (curr / avg)</dt>
            <dd className="mt-0.5 font-mono text-slate-200">
              {shown.currentDepth ?? '—'} / {shown.averageDepth ?? '—'}
            </dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2">
            <dt className="text-slate-400">Tempo (last / avg)</dt>
            <dd className="mt-0.5 font-mono text-slate-200">
              {shown.latestTempo ?? '—'} / {shown.averageTempo ?? '—'}
            </dd>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/60 p-2 sm:col-span-2 lg:col-span-3">
            <dt className="text-slate-400">Last context update timestamp</dt>
            <dd className="mt-0.5 truncate font-mono text-slate-200">
              {lastPublishedAtIso ?? 'Not yet sent to Gemini Live'}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
