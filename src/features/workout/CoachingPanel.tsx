import {
  Award,
  Brain,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { CoachingSeverity } from '../../engines/coachingTypes';
import { useAppStore } from '../../stores/appStore';

const SEVERITY_BADGE_STYLES: Record<CoachingSeverity, string> = {
  info: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  warning: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  critical: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
};

export function CoachingPanel() {
  const coachingEnabled = useAppStore((s) => s.coachingEnabled);
  const spokenCoachingEnabled = useAppStore((s) => s.spokenCoachingEnabled);
  const latestEvent = useAppStore((s) => s.coachingLatestEvent);
  const lastSpokenEvent = useAppStore((s) => s.lastSpokenCoachingEvent);
  const history = useAppStore((s) => s.coachingHistory);
  const stats = useAppStore((s) => s.coachingStats);
  const setCoachingEnabled = useAppStore((s) => s.setCoachingEnabled);
  const setSpokenCoachingEnabled = useAppStore((s) => s.setSpokenCoachingEnabled);

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Brain className="h-4 w-4 text-sky-400" />
            Coaching Decision Engine & Voice Delivery (Phase 3C)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Deterministic, cooldown-gated coaching events with optional spoken Gemini Live delivery.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCoachingEnabled(!coachingEnabled)}
            className={`inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium ${
              coachingEnabled
                ? 'border-emerald-500/40 bg-emerald-600/20 text-emerald-200 hover:bg-emerald-600/30'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:bg-slate-700'
            }`}
          >
            {coachingEnabled ? (
              <ToggleRight className="h-4 w-4 text-emerald-400" />
            ) : (
              <ToggleLeft className="h-4 w-4 text-slate-500" />
            )}
            Visual Coaching: {coachingEnabled ? 'On' : 'Off'}
          </button>

          <button
            type="button"
            onClick={() => setSpokenCoachingEnabled(!spokenCoachingEnabled)}
            className={`inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium ${
              spokenCoachingEnabled
                ? 'border-sky-500/40 bg-sky-600/20 text-sky-200 hover:bg-sky-600/30'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:bg-slate-700'
            }`}
          >
            {spokenCoachingEnabled ? (
              <Volume2 className="h-4 w-4 text-sky-400" />
            ) : (
              <VolumeX className="h-4 w-4 text-slate-500" />
            )}
            Spoken Coaching: {spokenCoachingEnabled ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {/* Latest Coaching Decision */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              Latest Coaching Decision
            </h3>
            {latestEvent && (
              <div className="flex items-center gap-2">
                <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  {latestEvent.category}
                </span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] uppercase ${SEVERITY_BADGE_STYLES[latestEvent.severity]}`}
                >
                  {latestEvent.severity}
                </span>
              </div>
            )}
          </div>

          {!coachingEnabled ? (
            <p className="mt-3 text-xs text-slate-500">
              Visual coaching engine is disabled. Toggle &ldquo;Visual Coaching&rdquo; above to
              resume evaluation.
            </p>
          ) : !latestEvent ? (
            <p className="mt-3 text-xs text-slate-500">
              No coaching events emitted yet. Start an active workout with reliable tracking to
              receive prioritized guidance.
            </p>
          ) : (
            <div className="mt-3 rounded border border-slate-800 bg-slate-900/60 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
                <span>
                  type: <strong className="text-slate-200">{latestEvent.type}</strong> (P
                  {latestEvent.priority})
                </span>
                <span>
                  {latestEvent.repNumber !== null ? `rep #${latestEvent.repNumber}` : 'live'}
                </span>
              </div>
              <p className="mt-2 text-sm text-slate-100">{latestEvent.message}</p>
              <div className="mt-2 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                <span>
                  measured:{' '}
                  {latestEvent.measuredValue !== null ? String(latestEvent.measuredValue) : 'unavailable'}
                </span>
                <span>
                  confidence:{' '}
                  {latestEvent.confidence !== null ? latestEvent.confidence.toFixed(2) : 'unavailable'}
                </span>
                <span>
                  spoken:{' '}
                  {!spokenCoachingEnabled
                    ? 'muted'
                    : lastSpokenEvent?.id === latestEvent.id
                      ? 'dispatched'
                      : 'standby'}
                </span>
              </div>
            </div>
          )}

          {/* Session Stats */}
          <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
            <div className="rounded border border-slate-800/80 bg-slate-900/50 p-2">
              <dt className="text-[11px] text-slate-400">Events</dt>
              <dd className="font-mono font-semibold text-slate-200">{stats.totalEvents}</dd>
            </div>
            <div className="rounded border border-slate-800/80 bg-slate-900/50 p-2">
              <dt className="text-[11px] text-slate-400">Corrections</dt>
              <dd className="font-mono font-semibold text-amber-300">{stats.correctionsCount}</dd>
            </div>
            <div className="rounded border border-slate-800/80 bg-slate-900/50 p-2">
              <dt className="text-[11px] text-slate-400">Reinforce</dt>
              <dd className="font-mono font-semibold text-emerald-300">
                {stats.reinforcementsCount}
              </dd>
            </div>
            <div className="rounded border border-slate-800/80 bg-slate-900/50 p-2">
              <dt className="text-[11px] text-slate-400">Milestones</dt>
              <dd className="font-mono font-semibold text-sky-300">{stats.milestonesCount}</dd>
            </div>
            <div className="rounded border border-slate-800/80 bg-slate-900/50 p-2">
              <dt className="text-[11px] text-slate-400">Improved</dt>
              <dd className="font-mono font-semibold text-indigo-300">
                {stats.improvementsDetected}
              </dd>
            </div>
          </dl>
        </div>

        {/* Recent Coaching History */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <Award className="h-3.5 w-3.5 text-emerald-400" />
            Recent Coaching History
          </h3>
          {history.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">No session coaching history yet.</p>
          ) : (
            <ul className="mt-3 max-h-52 space-y-2 overflow-y-auto pr-1 text-xs">
              {history.map((item) => (
                <li
                  key={item.id}
                  className="rounded border border-slate-800/80 bg-slate-900/70 px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="text-slate-200">{item.type}</span>
                    <span className={SEVERITY_BADGE_STYLES[item.severity].split(' ').pop()}>
                      {item.severity}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-300">{item.message}</p>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 flex items-center gap-1 text-[11px] text-slate-500">
            <ShieldCheck className="h-3 w-3 text-sky-400" />
            Last spoken: {lastSpokenEvent ? lastSpokenEvent.type : 'none'}
          </p>
        </div>
      </div>
    </section>
  );
}
