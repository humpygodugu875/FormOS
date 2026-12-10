# FORMOS Technical Decisions Log

## DEC-001: Runtime Requirement — Node.js >= 22.12.0
- **Decision**: Target Node.js `>= 22.12.0`.
- **Rationale**: Official documentation shows Vitest `v5.x` requires `Node.js >= 22.12.0`, Vite `v8.x` requires `20.19+` or `22.12+`, and `@google/genai` `v3.0.0+` requires `Node.js >= 22`.

## DEC-002: Verified Stack & Deferred Dependencies
- **Phase 0 installed dependencies (minimal core only)**:
  - Frontend: `react` (`^19.3.1`), `react-dom` (`^19.3.1`), `zustand` (`^5.1.0`), `lucide-react` (`^1.89.0`)
  - Styling/Build: `tailwindcss` (`^4.3.5`), `@tailwindcss/vite` (`^4.3.5`), `vite` (`^8.4.0`), `@vitejs/plugin-react` (`^6.3.0`), `typescript` (`~7.0.2`), `vitest` (`^5.1.2`)
  - Backend/Validation: `zod` (`^4.6.7`), `tsx` (`^4.23.15`), `@types/node` (`^26.6.11`)
- **Deferred dependencies** (per `PROJECT.md` rule *"Do not install all dependencies in advance"*):
  - `@mediapipe/tasks-vision` (`1.3.0`) deferred to **Phase 1**. Note: `FilesetResolver.forVisionTasks` WASM path must match the exact installed package version to avoid WebAssembly magic-word errors.
  - `@google/genai` (`v3.x`) deferred to **Phase 3**.

## DEC-003: TypeScript 7 Configuration Without Legacy Options
- **Decision**: Use three isolated `tsconfig` files (`tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.server.json`) checked via `tsc -p <config> --noEmit`.
- **Rationale**: TypeScript 7 removes `baseUrl`, `moduleResolution: "node"`, and defaults `types` to `[]`. Each config explicitly specifies `types` (`["vite/client"]` or `["node"]`), omits `baseUrl`, and avoids combining `composite: true` with `noEmit: true`.

## DEC-004: Minimal Node HTTP Server Without Express
- **Decision**: Implement `server/index.ts` using Node's built-in `node:http` module and `zod`.
- **Rationale**: Keeps Phase 0 dependencies minimal while still providing strict Zod environment validation and `/api/health` verification behind Vite's `/api` dev proxy.

## DEC-005: Gemini Live Ephemeral Token & Speech Fallback Plan (Phase 3 Design)
- **Decision**: Keep `GEMINI_API_KEY` server-side only. For Phase 3 Gemini Live API (`gemini-3.1-flash-live-preview`, `apiVersion: 'v1beta'`), mint short-lived ephemeral tokens (`ai.authTokens.create`) on the Node server. If Gemini Live is unstable or unavailable, fall back to browser `SpeechRecognition` / `SpeechSynthesis` (noting Chromium's `SpeechRecognition` relies on cloud endpoints and is broken in Electron shells).
