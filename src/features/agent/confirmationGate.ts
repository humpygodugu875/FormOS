import type { RegisteredToolName, ToolErrorCode } from './toolSchemas';

export const CONFIRMATION_REQUIRED_TOOLS = new Set<RegisteredToolName>([
  'start_workout',
  'resume_workout',
  'end_workout',
  'approve_workout_recommendation',
  'dismiss_workout_recommendation',
]);

export const DEFAULT_CONFIRMATION_TTL_MS = 30_000;

export interface PendingConfirmation {
  id: string;
  toolName: RegisteredToolName;
  argsKey: string;
  summary: string;
  createdAtMs: number;
  expiresAtMs: number;
  confirmed: boolean;
  confirmedAtMs: number | null;
}

export type TranscriptEvaluationOutcome =
  | 'no_pending'
  | 'confirmed'
  | 'cancelled'
  | 'ignored_unrelated'
  | 'expired';

const AFFIRMATIVE_PATTERNS = [
  /^yes(\s+(please|go ahead|do it|start|resume|end|confirm|sure|it|workout))?$/,
  /^yeah(\s+(please|go ahead|do it|sure))?$/,
  /^yep$/,
  /^yup$/,
  /^confirm(ed)?$/,
  /^go ahead$/,
  /^do it$/,
  /^let'?s do it$/,
  /^please do$/,
  /^sure(\s+(go ahead|thing))?$/,
  /^ok(ay)?(\s+(go ahead|start|resume|end|do it))?$/,
  /^sounds good$/,
  /^affirmative$/,
  /^approved$/,
];

const NEGATIVE_OR_CANCEL_PATTERNS = [
  /\bno\b/,
  /\bnope\b/,
  /\bnah\b/,
  /\bcancel\b/,
  /\bstop\b/,
  /\bdon'?t\b/,
  /\bdo not\b/,
  /\bwait\b/,
  /\bhold on\b/,
  /\bnever mind\b/,
  /\bnot now\b/,
];

function normalizeUtterance(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,!]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isExplicitAffirmativeUtterance(rawText: string): boolean {
  if (rawText.includes('?')) {
    return false;
  }
  const normalized = normalizeUtterance(rawText);
  if (!normalized) {
    return false;
  }
  if (NEGATIVE_OR_CANCEL_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return false;
  }
  return AFFIRMATIVE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isExplicitNegativeUtterance(rawText: string): boolean {
  const normalized = normalizeUtterance(rawText);
  if (!normalized) return false;
  return NEGATIVE_OR_CANCEL_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Produces a canonical key for tool arguments excluding the LLM-supplied user_confirmed flag,
 * binding confirmation strictly to the action and its functional parameters.
 */
export function canonicalArgsKey(
  _toolName: RegisteredToolName,
  args: Record<string, unknown>,
): string {
  const entries = Object.entries(args)
    .filter(([key, val]) => key !== 'user_confirmed' && val !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(Object.fromEntries(entries));
}

function buildConfirmationSummary(
  toolName: RegisteredToolName,
  args: Record<string, unknown>,
): string {
  switch (toolName) {
    case 'start_workout':
      return `Start ${String(args.workout_type ?? 'squat')} workout`;
    case 'resume_workout':
      return 'Resume paused workout';
    case 'end_workout':
      return 'End current workout and save summary';
    case 'approve_workout_recommendation':
      return `Approve workout target recommendation (${String(args.recommendation_id ?? 'pending')})`;
    case 'dismiss_workout_recommendation':
      return `Dismiss workout target recommendation (${String(args.recommendation_id ?? 'pending')})`;
    default:
      return toolName;
  }
}

/**
 * Application-enforced single-use confirmation gate for consequential workout actions.
 * Gemini cannot bypass this gate solely by passing user_confirmed=true in a tool call.
 */
export class ConfirmationGate {
  private readonly ttlMs: number;
  private pending: PendingConfirmation | null = null;
  private seq = 0;

  constructor(ttlMs = DEFAULT_CONFIRMATION_TTL_MS) {
    this.ttlMs = Math.max(1000, ttlMs);
  }

  getPending(nowMs = Date.now()): PendingConfirmation | null {
    if (this.pending && nowMs > this.pending.expiresAtMs) {
      this.pending = null;
    }
    return this.pending;
  }

  cancelPending(): void {
    this.pending = null;
  }

  createPending(
    toolName: RegisteredToolName,
    args: Record<string, unknown>,
    nowMs = Date.now(),
  ): PendingConfirmation {
    const argsKey = canonicalArgsKey(toolName, args);
    const existing = this.getPending(nowMs);
    if (existing && existing.toolName === toolName && existing.argsKey === argsKey) {
      return existing;
    }

    const created: PendingConfirmation = {
      id: `conf-${++this.seq}-${nowMs}`,
      toolName,
      argsKey,
      summary: buildConfirmationSummary(toolName, args),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      confirmed: false,
      confirmedAtMs: null,
    };
    this.pending = created;
    return created;
  }

  /**
   * Explicitly grants confirmation (from UI button or verified affirmative turn).
   */
  grantConfirmation(pendingId?: string, nowMs = Date.now()): PendingConfirmation | null {
    const current = this.getPending(nowMs);
    if (!current) {
      return null;
    }
    if (pendingId && current.id !== pendingId) {
      return null;
    }
    current.confirmed = true;
    current.confirmedAtMs = nowMs;
    return current;
  }

  /**
   * Evaluates a user speech transcript against any pending confirmation.
   * Only explicit affirmative speech approves; negative/unrelated finished turns cancel.
   */
  evaluateUserTranscript(
    text: string,
    isFinished: boolean,
    nowMs = Date.now(),
  ): TranscriptEvaluationOutcome {
    if (!this.pending) {
      return 'no_pending';
    }
    if (nowMs > this.pending.expiresAtMs) {
      this.pending = null;
      return 'expired';
    }
    if (this.pending.confirmed) {
      return 'confirmed';
    }

    if (isExplicitNegativeUtterance(text)) {
      this.pending = null;
      return 'cancelled';
    }

    if (isExplicitAffirmativeUtterance(text)) {
      this.pending.confirmed = true;
      this.pending.confirmedAtMs = nowMs;
      return 'confirmed';
    }

    if (isFinished && text.trim().length > 0) {
      // Unrelated completed speech cancels unconfirmed prompt so it cannot authorize later.
      this.pending = null;
      return 'cancelled';
    }

    return 'ignored_unrelated';
  }

  /**
   * Enforces confirmation before executing a tool. Consumes confirmation atomically on success.
   */
  authorizeExecution(
    toolName: RegisteredToolName,
    args: Record<string, unknown>,
    nowMs = Date.now(),
  ):
    | { ok: true }
    | {
        ok: false;
        code: Extract<ToolErrorCode, 'CONFIRMATION_REQUIRED' | 'CONFIRMATION_EXPIRED'>;
        message: string;
        pending?: PendingConfirmation;
      } {
    if (!CONFIRMATION_REQUIRED_TOOLS.has(toolName)) {
      return { ok: true };
    }

    const argsKey = canonicalArgsKey(toolName, args);

    if (this.pending && nowMs > this.pending.expiresAtMs) {
      this.pending = null;
      return {
        ok: false,
        code: 'CONFIRMATION_EXPIRED',
        message:
          'The previous confirmation expired. Please ask the user again for explicit confirmation.',
      };
    }

    const userConfirmedArg = args.user_confirmed === true;
    const matchesPending =
      this.pending !== null &&
      this.pending.toolName === toolName &&
      this.pending.argsKey === argsKey;

    if (userConfirmedArg && matchesPending && this.pending!.confirmed) {
      // Single-use consumption: prevent reuse across repeated or different calls.
      this.pending = null;
      return { ok: true };
    }

    const pending = this.createPending(toolName, args, nowMs);
    return {
      ok: false,
      code: 'CONFIRMATION_REQUIRED',
      pending,
      message: `Explicit user confirmation is required before executing ${toolName}. Ask the user to confirm (${pending.summary}) and wait for their explicit yes.`,
    };
  }
}
