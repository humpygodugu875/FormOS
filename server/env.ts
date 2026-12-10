import { z } from 'zod';

export const ServerEnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  GEMINI_API_KEY: z.string().optional().default(''),
});

export type ServerEnv = z.infer<typeof ServerEnvSchema>;

export function loadServerEnv(rawEnv: Record<string, string | undefined>): ServerEnv {
  return ServerEnvSchema.parse(rawEnv);
}

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('formos-server'),
  geminiConfigured: z.boolean(),
  timestamp: z.string(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
