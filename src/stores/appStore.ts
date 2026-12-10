import { create } from 'zustand';
import type { DiagnosticEvent, WorkoutState } from '../types/contracts';

export interface ServerHealthStatus {
  status: 'unknown' | 'ok' | 'unreachable';
  geminiConfigured: boolean;
  checkedAtIso: string | null;
  error?: string;
}

interface AppStoreState {
  phase: string;
  workout: WorkoutState;
  serverHealth: ServerHealthStatus;
  diagnostics: DiagnosticEvent[];
  setServerHealth: (health: ServerHealthStatus) => void;
  addDiagnostic: (event: Omit<DiagnosticEvent, 'id' | 'timestampIso'>) => void;
}

const initialWorkoutState: WorkoutState = {
  status: 'idle',
  exerciseId: 'bodyweight_squat',
  currentSet: 1,
  targetReps: 10,
  completedReps: 0,
  restRemainingSeconds: 0,
  startedAtIso: null,
  elapsedSeconds: 0,
};

export const useAppStore = create<AppStoreState>((set) => ({
  phase: 'Phase 0 — Architecture & Minimal Scaffold',
  workout: initialWorkoutState,
  serverHealth: {
    status: 'unknown',
    geminiConfigured: false,
    checkedAtIso: null,
  },
  diagnostics: [
    {
      id: 'init-0',
      timestampIso: new Date().toISOString(),
      subsystem: 'environment',
      level: 'info',
      message: 'Phase 0 minimal store initialized.',
    },
  ],
  setServerHealth: (serverHealth) => set({ serverHealth }),
  addDiagnostic: (event) =>
    set((state) => ({
      diagnostics: [
        {
          ...event,
          id: `diag-${Date.now()}-${state.diagnostics.length}`,
          timestampIso: new Date().toISOString(),
        },
        ...state.diagnostics,
      ].slice(0, 50),
    })),
}));
