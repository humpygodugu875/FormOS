import {
  computeWorkoutContextSignature,
  extractWorkoutContext,
  type WorkoutContext,
  type WorkoutStoreSource,
} from './workoutContext';

export interface WorkoutContextBridgeOptions {
  throttleMs?: number;
  getSource: () => WorkoutStoreSource;
  onPublish: (context: WorkoutContext) => void;
  now?: () => number;
}

/**
 * Throttled, deduplicated WorkoutContext publisher that transmits meaningful state changes
 * without per-frame React renders or duplicate transmissions.
 */
export class WorkoutContextBridge {
  private readonly throttleMs: number;
  private readonly getSource: () => WorkoutStoreSource;
  private readonly onPublish: (context: WorkoutContext) => void;
  private readonly now: () => number;

  private lastSignature: string | null = null;
  private lastPublishedAtMs = -Infinity;
  private trailingTimer: ReturnType<typeof setTimeout> | null = null;
  private active = false;

  constructor(options: WorkoutContextBridgeOptions) {
    this.throttleMs = Math.max(0, options.throttleMs ?? 600);
    this.getSource = options.getSource;
    this.onPublish = options.onPublish;
    this.now = options.now ?? (() => Date.now());
  }

  start(emitInitial = true): void {
    this.active = true;
    this.lastSignature = null;
    if (emitInitial) {
      this.evaluate(true);
    }
  }

  stop(): void {
    this.active = false;
    if (this.trailingTimer !== null) {
      clearTimeout(this.trailingTimer);
      this.trailingTimer = null;
    }
    this.lastSignature = null;
  }

  evaluate(force = false): boolean {
    if (!this.active) {
      return false;
    }

    const nowMs = this.now();
    const context = extractWorkoutContext(this.getSource(), nowMs);
    const signature = computeWorkoutContextSignature(context);

    if (!force && signature === this.lastSignature) {
      return false;
    }

    const elapsed = nowMs - this.lastPublishedAtMs;
    if (!force && elapsed < this.throttleMs) {
      if (this.trailingTimer === null) {
        const waitMs = Math.max(1, this.throttleMs - elapsed);
        this.trailingTimer = setTimeout(() => {
          this.trailingTimer = null;
          this.evaluate(false);
        }, waitMs);
      }
      return false;
    }

    if (this.trailingTimer !== null) {
      clearTimeout(this.trailingTimer);
      this.trailingTimer = null;
    }

    this.lastSignature = signature;
    this.lastPublishedAtMs = nowMs;
    this.onPublish(context);
    return true;
  }
}
