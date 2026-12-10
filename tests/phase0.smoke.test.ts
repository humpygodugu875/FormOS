import { describe, expect, it } from 'vitest';
import { HealthResponseSchema, loadServerEnv } from '../server/env';
import { useAppStore } from '../src/stores/appStore';

describe('Phase 0 smoke checks', () => {
  it('validates server environment defaults without requiring an API key', () => {
    const env = loadServerEnv({});
    expect(env.PORT).toBe(8787);
    expect(env.CLIENT_ORIGIN).toBe('http://localhost:5173');
    expect(env.GEMINI_API_KEY).toBe('');
  });

  it('validates health response contract', () => {
    const parsed = HealthResponseSchema.parse({
      status: 'ok',
      service: 'formos-server',
      geminiConfigured: false,
      timestamp: new Date().toISOString(),
    });
    expect(parsed.status).toBe('ok');
  });

  it('initializes shared Zustand store in idle state', () => {
    const state = useAppStore.getState();
    expect(state.workout.status).toBe('idle');
    expect(state.workout.exerciseId).toBe('bodyweight_squat');
  });
});
