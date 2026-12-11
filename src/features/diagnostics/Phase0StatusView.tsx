import { useState } from 'react';
import { Activity, CheckCircle2, Power, Server, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { CameraPosePanel } from '../camera/CameraPosePanel';
import { SquatLabPanel } from '../workout/SquatLabPanel';
import { CoachingPanel } from '../workout/CoachingPanel';
import { VoiceAssistantPanel } from '../voice/VoiceAssistantPanel';
import { WorkoutContextDebugPanel } from '../agent/WorkoutContextDebugPanel';
import { TrainingProfilePanel } from '../profile/TrainingProfilePanel';

export function Phase0StatusView() {
  const { phase, workout, serverHealth, diagnostics, setServerHealth, addDiagnostic } =
    useAppStore();
  const [checking, setChecking] = useState(false);
  const [cameraPanelMounted, setCameraPanelMounted] = useState(true);

  async function checkServerHealth() {
    setChecking(true);
    try {
      const response = await fetch('/api/health');
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as {
        status: string;
        geminiConfigured: boolean;
      };
      setServerHealth({
        status: payload.status === 'ok' ? 'ok' : 'unreachable',
        geminiConfigured: Boolean(payload.geminiConfigured),
        checkedAtIso: new Date().toISOString(),
      });
      addDiagnostic({
        subsystem: 'server',
        level: 'info',
        message: `Backend health ok (geminiConfigured=${Boolean(payload.geminiConfigured)}).`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setServerHealth({
        status: 'unreachable',
        geminiConfigured: false,
        checkedAtIso: new Date().toISOString(),
        error: message,
      });
      addDiagnostic({
        subsystem: 'server',
        level: 'warn',
        message: `Backend health check failed: ${message}`,
      });
    } finally {
      setChecking(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col gap-6 px-6 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <p className="text-xs font-semibold tracking-widest text-sky-400 uppercase">
            FORMOS Feasibility Laboratory
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-100">{phase}</h1>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCameraPanelMounted((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            <Power className="h-3.5 w-3.5 text-sky-400" />
            {cameraPanelMounted ? 'Unmount Camera Panel' : 'Mount Camera Panel'}
          </button>
          <span className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300">
            <ShieldCheck className="h-4 w-4 text-sky-400" />
            Local-first deterministic core
          </span>
        </div>
      </header>

      {cameraPanelMounted && <CameraPosePanel />}

      <VoiceAssistantPanel />

      <WorkoutContextDebugPanel />

      <SquatLabPanel />

      <TrainingProfilePanel />

      <CoachingPanel />

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              <Server className="h-4 w-4 text-sky-400" />
              Backend API Health
            </h2>
            <button
              type="button"
              onClick={checkServerHealth}
              disabled={checking}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {checking ? 'Checking...' : 'Check /api/health'}
            </button>
          </div>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-400">Status</dt>
              <dd className="font-mono text-slate-200">{serverHealth.status}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-400">Gemini key configured</dt>
              <dd className="font-mono text-slate-200">
                {serverHealth.geminiConfigured ? 'true' : 'false'}
              </dd>
            </div>
            {serverHealth.error && (
              <div className="flex justify-between text-amber-400">
                <dt>Error</dt>
                <dd className="font-mono text-xs">{serverHealth.error}</dd>
              </div>
            )}
          </dl>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Activity className="h-4 w-4 text-emerald-400" />
            Shared Workout Store Contract
          </h2>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-400">Workout state</dt>
              <dd className="font-mono text-slate-200">{workout.status}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-400">Default exercise</dt>
              <dd className="font-mono text-slate-200">{workout.exerciseId}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-400">Target reps</dt>
              <dd className="font-mono text-slate-200">{workout.targetReps}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <CheckCircle2 className="h-4 w-4 text-sky-400" />
          Diagnostic Log
        </h2>
        <ul className="mt-3 space-y-2 font-mono text-xs text-slate-300">
          {diagnostics.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-950/60 px-3 py-2"
            >
              <span>
                [{item.level.toUpperCase()}] [{item.subsystem}] {item.message}
              </span>
              <span className="text-slate-500">{item.timestampIso}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
