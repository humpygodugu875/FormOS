# FORMOS Incremental Implementation Plan

| Phase | Scope | Acceptance Gate | Status |
|---|---|---|---|
| **0** | Environment, compatibility, architecture, minimal project | Install, render, type-check and build succeed; blockers documented | **CONDITIONAL PASS** (Automated checks, HTTP health, and Git checkpoint done; Chrome DOM render blocked by `DevToolsActivePort` ENOENT) |
| **1** | Webcam and pose tracking | Real landmarks follow movement; camera stops correctly | **Planned** ([Phase 1 CV Plan](./PHASE1_COMPUTER_VISION.md)) — awaiting Phase 0 PASS & implementation approval |
| **2** | Squat engine and tempo | Controlled rep trials, tracking-loss and duplicate prevention pass | Pending Phase 1 |
| **3** | Voice conversation | Actual microphone input and spoken contextual responses | Pending Phase 2 |
| **4** | Tool calling and shared workout state | Commands execute real actions; compound requests and errors handled | Pending Phase 3 |
| **5** | Core integration (GO/NO-GO gate) | Camera, voice and state work simultaneously without interference | Pending Phase 4 |
| **6** | Memory and PRs | Actual sessions survive reload; records computed correctly | Pending Phase 5 |
| **7** | Adaptive coaching and verification | Actual before/after measurements and explainable decisions | Pending Phase 6 |
| **8** | Reliability testing | Extended operation, failure fallbacks and evidence-based readiness report | Pending Phase 7 |

## Phase 0 Checklist

- [x] Inspect existing workspace and CLI tools (`node`, `npm.cmd`, `git`).
- [x] Verify compatible package versions and breaking changes against official documentation.
- [x] Define minimal typed contracts (`src/types/contracts.ts`) and security boundaries (`.gitignore`, `.env.example`, `server/env.ts`).
- [x] Scaffold minimal React + Vite + TypeScript + Tailwind v4 + Zustand frontend and Node + Zod backend.
- [x] Run `npm.cmd install` and verify all 15 declared packages resolve with 0 vulnerabilities.
- [x] Run `npm.cmd run typecheck`, `npm.cmd test`, and `npm.cmd run build`.
- [x] Start `dev:server` and `dev:client` and verify `/api/health` (direct and Vite-proxied) and `/` HTTP 200 responses.
- [x] Initialize Git repository (`git init`), verify `.gitignore` exclusions, and commit Phase 0 checkpoint.
- [ ] Verify interactive React DOM render in Chrome (blocked by missing `DevToolsActivePort`; requires Chrome remote debugging enabled or manual browser confirmation).
