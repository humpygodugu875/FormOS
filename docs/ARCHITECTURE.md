# FORMOS Architecture

## 1. System Data Flow

```text
Camera → Pose engine → Exercise engine → Movement events
Microphone → Voice service → AI service → Validated tool registry
Movement events + Workout state + Memory → Coaching/adaptation engine
Coaching → Speech or approved action → Verification → Memory
```

## 2. Ownership Boundaries

- **Deterministic Core (`src/engines/`, `src/stores/`)**: Owns knee angle math, squat state machine (`not_ready`, `standing`, `descending`, `lowered`, `ascending`, `completed`, `tracking_lost`), rep counting, rest timers, workout state transitions, personal record calculation, and before/after tempo statistics.
- **Voice & AI Layer (`src/features/voice/`, `src/features/conversation/`, `server/`)**: Owns conversational intent interpretation, spoken responses, and validated tool selection. Never mutates state directly or fabricates measurements.
- **Memory & Storage (`src/features/memory/`, `src/services/`)**: Persists structured `UserProfile`, `WorkoutSession`, `PersonalRecord`, and `CoachingEvent` entries locally behind a storage interface without storing raw audio or video.

## 3. Planned Module Layout

```text
src/
  features/
    camera/         # Phase 1: webcam permission, stream lifecycle, stop cleanup
    pose/           # Phase 1: MediaPipe PoseLandmarker + canvas overlay
    exercises/      # Phase 2: squat angle calculation, state machine, tempo
    voice/          # Phase 3: Gemini Live audio / Web Speech fallback
    conversation/   # Phase 3-4: transcript, tool call logs, confirmation flow
    workout/        # Phase 4-5: workout controls, timers, live dashboard
    memory/         # Phase 6: profile, session history, PRs
    diagnostics/    # Phase 0+: subsystem health, errors, report export
  engines/          # Pure deterministic functions (angles, squat FSM, stats)
  stores/           # Zustand shared state
  services/         # Storage adapter, API client
  types/            # Shared contracts (src/types/contracts.ts)
server/             # Minimal Node.js HTTP server, Zod env/tool validation, Gemini credentials
tests/              # Vitest unit and integration tests
docs/               # Architecture, decisions, implementation plan, test reports
```

## 4. Shared Contracts (`src/types/contracts.ts`)

Phase 0 defines minimal typed interfaces for:
`PoseFrame`, `ExerciseEvent`, `MovementMetrics`, `WorkoutState`, `CoachingEvent`, `VoiceCommand`, `ToolCall`, `ToolResult`, `UserProfile`, `WorkoutSession`, `PersonalRecord`, and `DiagnosticEvent`.

## 5. Security & Credential Boundary

- `GEMINI_API_KEY` remains exclusively on the Node.js backend (`server/env.ts`).
- When Gemini Live API is enabled in Phase 3, the backend will mint short-lived ephemeral tokens (`ai.authTokens.create`) so the browser client connects without ever receiving the permanent API key.
- `.env` and `.env.*` are git-ignored; only `.env.example` is tracked.
