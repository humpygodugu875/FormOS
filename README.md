# FORMOS — Feasibility Laboratory

FORMOS is a voice-first, computer-vision-powered personal fitness trainer prototype built to validate technical feasibility before ThinkSprint.

## Core Principles

1. **Local Vision Processing**: Webcam frames are processed locally via MediaPipe Pose Landmarker; raw frames are never uploaded.
2. **Deterministic Physical Measurements**: Knee angles, repetition counts, timers, tempo variability, and personal records are computed deterministically by application logic—never invented by an LLM.
3. **Validated AI Control**: Conversational coaching selects from validated application tools and must receive tool execution results before confirming state changes.
4. **Incremental Gated Delivery**: Each phase in [PROJECT.md](./PROJECT.md) must pass its acceptance gate before advancing.

## Documentation

- [Architecture](./docs/ARCHITECTURE.md)
- [Implementation Plan](./docs/IMPLEMENTATION_PLAN.md)
- [Technical Decisions](./docs/DECISIONS.md)
- [Test & Verification Report](./docs/TEST_REPORT.md)

## Local Setup (Pending Node.js >= 22.12.0)

1. Copy `.env.example` to `.env` and set `GEMINI_API_KEY` on the server side when running Phase 3+ voice experiments.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run type-check and unit tests:
   ```bash
   npm run typecheck
   npm test
   ```
4. Start frontend and backend in separate terminals:
   ```bash
   npm run dev:server
   npm run dev:client
   ```
