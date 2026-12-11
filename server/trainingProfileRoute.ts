import type { IncomingMessage, ServerResponse } from 'node:http';
import type { z } from 'zod';
import { HealthResponseSchema, type ServerEnv } from './env.js';
import { computeRecommendationAnalytics } from './recommendationAnalytics.js';
import { generateWorkoutRecommendation } from './recommendationEngine.js';
import {
  RecommendationAnalyticsRequestSchema,
  RecommendationAnalyticsResponseSchema,
  RecommendationEvaluateRequestSchema,
} from './recommendationTypes.js';
import { analyzeTrainingProfile } from './trainingProfileAnalyzer.js';
import {
  MAX_PROFILE_REQUEST_BYTES,
  TrainingProfileAnalyzeRequestSchema,
} from './trainingProfileTypes.js';

export const TRAINING_PROFILE_ANALYZE_PATH = '/api/training-profile/analyze';
export const RECOMMENDATION_EVALUATE_PATH = '/api/recommendations/evaluate';
export const RECOMMENDATION_ANALYTICS_PATH = '/api/recommendations/analytics';

function sendJson(res: ServerResponse, statusCode: number, body: unknown, extraHeaders?: Record<string, string>): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json', ...extraHeaders });
  res.end(JSON.stringify(body));
}

function readJsonBodyWithLimit(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; raw: string } | { ok: false; status: number; code: string; message: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        chunks.length = 0;
        resolve({
          ok: false,
          status: 413,
          code: 'PAYLOAD_TOO_LARGE',
          message: `Request body exceeds the ${maxBytes}-byte limit.`,
        });
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({
        ok: true,
        raw: Buffer.concat(chunks).toString('utf8'),
      });
    });

    req.on('error', (error: Error) => {
      if (settled) return;
      settled = true;
      resolve({
        ok: false,
        status: 400,
        code: 'READ_ERROR',
        message: error.message || 'Unable to read request body.',
      });
    });
  });
}

async function parseValidatedJsonRequest<TSchema extends z.ZodTypeAny>(
  req: IncomingMessage,
  res: ServerResponse,
  schema: TSchema,
): Promise<z.infer<TSchema> | null> {
  const bodyResult = await readJsonBodyWithLimit(req, MAX_PROFILE_REQUEST_BYTES);
  if (!bodyResult.ok) {
    sendJson(
      res,
      bodyResult.status,
      {
        error: bodyResult.code,
        message: bodyResult.message,
      },
      bodyResult.status === 413 ? { Connection: 'close' } : undefined,
    );
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bodyResult.raw);
  } catch {
    sendJson(res, 400, {
      error: 'INVALID_JSON',
      message: 'Request body must be valid JSON.',
    });
    return null;
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    sendJson(res, 400, {
      error: 'INVALID_REQUEST',
      message: validated.error.issues
        .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
        .join('; '),
    });
    return null;
  }

  return validated.data;
}

/**
 * Shared HTTP request handler for FORMOS backend API endpoints.
 * Preserves GET /api/health and handles /api/training-profile/analyze,
 * /api/recommendations/evaluate, and /api/recommendations/analytics.
 */
export async function handleFormosHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  env: ServerEnv,
): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', env.CLIENT_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && req.url === '/api/health') {
      const payload = HealthResponseSchema.parse({
        status: 'ok',
        service: 'formos-server',
        geminiConfigured: env.GEMINI_API_KEY.trim().length > 0,
        timestamp: new Date().toISOString(),
      });
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === 'POST' && req.url === TRAINING_PROFILE_ANALYZE_PATH) {
      const data = await parseValidatedJsonRequest(req, res, TrainingProfileAnalyzeRequestSchema);
      if (!data) return;

      const profile = analyzeTrainingProfile(
        data.sessions,
        data.referenceNowIso ?? new Date().toISOString(),
        { recentWindowSize: data.recentWindowSize },
      );

      sendJson(res, 200, profile);
      return;
    }

    if (req.method === 'POST' && req.url === RECOMMENDATION_EVALUATE_PATH) {
      const data = await parseValidatedJsonRequest(req, res, RecommendationEvaluateRequestSchema);
      if (!data) return;

      const recommendation = generateWorkoutRecommendation(
        data.trainingProfile,
        data.currentTargetReps,
        data.config,
        data.referenceNowIso ?? new Date().toISOString(),
      );

      sendJson(res, 200, recommendation);
      return;
    }

    if (req.method === 'POST' && req.url === RECOMMENDATION_ANALYTICS_PATH) {
      const data = await parseValidatedJsonRequest(req, res, RecommendationAnalyticsRequestSchema);
      if (!data) return;

      const analytics = computeRecommendationAnalytics(
        data.records,
        data.referenceNowIso ?? new Date().toISOString(),
        { sessions: data.sessions },
      );

      const validatedResponse = RecommendationAnalyticsResponseSchema.parse(analytics);
      sendJson(res, 200, validatedResponse);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    if (!res.headersSent) {
      const message = error instanceof Error ? error.message : 'Unexpected internal server error.';
      sendJson(res, 500, {
        error: 'INTERNAL_ERROR',
        message,
      });
    }
  }
}
