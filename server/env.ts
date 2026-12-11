import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

export const ServerEnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_LIVE_MODEL: z.string().trim().min(1).default('gemini-3.8-live'),
  GEMINI_LIVE_VOICE: z.string().trim().min(1).default('Puck'),
});

export type ServerEnv = z.infer<typeof ServerEnvSchema>;

/**
 * Parses a local .env file without overriding already-set process environment variables
 * and without logging any secret values.
 */
export function readDotEnvDefaults(dotEnvPath = resolve(process.cwd(), '.env')): Record<string, string> {
  if (!existsSync(dotEnvPath)) {
    return {};
  }

  const parsed: Record<string, string> = {};
  const lines = readFileSync(dotEnvPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) {
      parsed[key] = value;
    }
  }
  return parsed;
}

export function loadServerEnv(
  rawEnv: Record<string, string | undefined>,
  options: { loadDotEnv?: boolean } = {},
): ServerEnv {
  const fileDefaults = options.loadDotEnv ? readDotEnvDefaults() : {};
  return ServerEnvSchema.parse({
    ...fileDefaults,
    ...rawEnv,
  });
}

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('formos-server'),
  geminiConfigured: z.boolean(),
  timestamp: z.string(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
