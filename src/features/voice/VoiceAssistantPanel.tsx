import {
  AlertTriangle,
  Check,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Volume2,
  X,
} from 'lucide-react';
import type { AgentActivityState } from '../../stores/appStore';
import { useVoiceConnection } from './useVoiceConnection';
import type { VoiceConnectionState } from './voiceTypes';

const STATE_LABELS: Record<VoiceConnectionState, string> = {
  disconnected: 'Disconnected',
  requesting_permission: 'Requesting Mic Permission',
  connecting: 'Connecting to Gemini Live',
  connected: 'Connected',
  listening: 'Listening',
  speaking: 'FORMOS Speaking',
  reconnecting: 'Reconnecting',
  error: 'Error',
};

const STATE_BADGE_STYLES: Record<VoiceConnectionState, string> = {
  disconnected: 'border-slate-700 bg-slate-800/80 text-slate-300',
  requesting_permission: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  connecting: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  connected: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  listening: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  speaking: 'border-indigo-500/50 bg-indigo-500/20 text-indigo-200',
  reconnecting: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  error: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
};

const AGENT_ACTIVITY_LABELS: Record<AgentActivityState, string> = {
  idle: 'Idle',
  listening: 'Listening',
  thinking: 'Thinking',
  requesting_action: 'Requesting action',
  confirming_action: 'Confirming action',
  executing_action: 'Executing action',
  action_completed: 'Action completed',
  action_failed: 'Action failed',
};

export function VoiceAssistantPanel() {
  const {
    voiceStatus,
    voiceError,
    voiceTranscript,
    agentActivity,
    pendingConfirmation,
    toolLogs,
    connect,
    reconnect,
    disconnect,
    confirmPendingAction,
    cancelPendingAction,
  } = useVoiceConnection();

  const canConnect = voiceStatus === 'disconnected' || voiceStatus === 'error';
  const isBusyTransition =
    voiceStatus === 'requesting_permission' ||
    voiceStatus === 'connecting' ||
    voiceStatus === 'reconnecting';
  const isActive =
    voiceStatus === 'connected' || voiceStatus === 'listening' || voiceStatus === 'speaking';

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Mic className="h-4 w-4 text-sky-400" />
            FORMOS Voice Trainer (Gemini Live API + Tool Agent)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Bidirectional audio (16 kHz PCM in / 24 kHz PCM out) with validated action execution.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-xs ${STATE_BADGE_STYLES[voiceStatus]}`}
          >
            {isBusyTransition && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {voiceStatus === 'listening' && (
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
            )}
            {voiceStatus === 'speaking' && <Volume2 className="h-3.5 w-3.5 animate-pulse" />}
            {STATE_LABELS[voiceStatus]}
          </span>

          <span className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-950/70 px-2.5 py-1 font-mono text-[11px] text-slate-300">
            Agent: {AGENT_ACTIVITY_LABELS[agentActivity]}
          </span>

          <button
            type="button"
            onClick={() => void connect()}
            disabled={!canConnect}
            className="inline-flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-600/20 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-600/30 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Mic className="h-3.5 w-3.5" />
            Start Voice
          </button>

          <button
            type="button"
            onClick={() => void disconnect()}
            disabled={voiceStatus === 'disconnected'}
            className="inline-flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-600/20 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-600/30 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <PhoneOff className="h-3.5 w-3.5" />
            Disconnect
          </button>

          {(isActive || voiceStatus === 'error') && (
            <button
              type="button"
              onClick={() => void reconnect()}
              className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reconnect
            </button>
          )}
        </div>
      </div>

      {voiceError && (
        <div className="mt-4 flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <div>
            <span className="font-semibold">
              {voiceError.code === 'permission_denied' || voiceError.code === 'mic_unavailable'
                ? 'Microphone Error'
                : 'Connection Error'}
              :
            </span>{' '}
            {voiceError.message}
          </div>
        </div>
      )}

      {pendingConfirmation && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-2.5 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <span className="font-semibold">Confirmation required:</span>{' '}
              {pendingConfirmation.summary} (say &ldquo;yes&rdquo; to confirm)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={confirmPendingAction}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-600/20 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-600/30"
            >
              <Check className="h-3 w-3" />
              Confirm
            </button>
            <button
              type="button"
              onClick={cancelPendingAction}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700"
            >
              <X className="h-3 w-3" />
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {/* Audio Activity & Recent Tool Calls */}
        <div className="flex flex-col gap-4 rounded-lg border border-slate-800 bg-slate-950/60 p-4">
          <div>
            <h3 className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              Audio Activity
            </h3>
            <div className="mt-3 flex flex-col gap-2.5">
              <div
                className={`flex items-center justify-between rounded border px-3 py-2 text-xs ${
                  voiceStatus === 'listening'
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                    : 'border-slate-800 bg-slate-900/50 text-slate-400'
                }`}
              >
                <span className="flex items-center gap-2">
                  {voiceStatus === 'listening' ? (
                    <Mic className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <MicOff className="h-4 w-4 text-slate-500" />
                  )}
                  Microphone Input
                </span>
                <span className="font-mono">{isActive ? 'streaming' : 'off'}</span>
              </div>

              <div
                className={`flex items-center justify-between rounded border px-3 py-2 text-xs ${
                  voiceStatus === 'speaking'
                    ? 'border-indigo-500/50 bg-indigo-950/40 text-indigo-200'
                    : 'border-slate-800 bg-slate-900/50 text-slate-400'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Volume2
                    className={`h-4 w-4 ${
                      voiceStatus === 'speaking' ? 'animate-pulse text-indigo-400' : 'text-slate-500'
                    }`}
                  />
                  FORMOS Voice Output
                </span>
                <span className="font-mono">
                  {voiceStatus === 'speaking' ? 'speaking' : isActive ? 'standby' : 'idle'}
                </span>
              </div>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-3">
            <h4 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <Terminal className="h-3 w-3 text-sky-400" />
              Recent Tool Actions
            </h4>
            {toolLogs.length === 0 ? (
              <p className="mt-2 text-[11px] text-slate-500">No tool calls executed yet.</p>
            ) : (
              <ul className="mt-2 max-h-28 space-y-1.5 overflow-y-auto text-[11px]">
                {toolLogs.slice(0, 5).map((item) => (
                  <li
                    key={item.id}
                    className="rounded border border-slate-800/80 bg-slate-900/70 px-2 py-1"
                  >
                    <div className="flex items-center justify-between font-mono">
                      <span className="text-slate-200">{item.toolName}</span>
                      <span className={item.success ? 'text-emerald-400' : 'text-amber-400'}>
                        {item.success ? 'OK' : item.code ?? 'ERR'}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-slate-400">{item.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Live Transcript */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 lg:col-span-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-300 uppercase">
            <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
            Live Conversation Transcript
          </h3>
          {voiceTranscript.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">
              {isActive
                ? 'Connected. Speak naturally to start talking with FORMOS.'
                : 'No transcript yet. Click "Start Voice" to connect.'}
            </p>
          ) : (
            <ul className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1 text-xs">
              {voiceTranscript.map((entry) => (
                <li
                  key={entry.id}
                  className={`rounded border px-3 py-2 ${
                    entry.role === 'assistant'
                      ? 'border-indigo-500/30 bg-indigo-950/20 text-slate-100'
                      : 'border-slate-800 bg-slate-900/70 text-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span
                      className={`font-semibold uppercase ${
                        entry.role === 'assistant' ? 'text-indigo-300' : 'text-sky-300'
                      }`}
                    >
                      {entry.role === 'assistant' ? 'FORMOS' : 'You'}
                    </span>
                    <span className="font-mono text-slate-500">
                      {new Date(entry.timestampIso).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="mt-1 leading-relaxed">{entry.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
