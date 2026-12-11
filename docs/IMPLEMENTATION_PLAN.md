# FORMOS Incremental Implementation Plan

| Phase | Scope | Acceptance Gate | Status |
|---|---|---|---|
| **0** | Environment, compatibility, architecture, minimal project | Install, render, type-check and build succeed; blockers documented | **PASS** |
| **1** | Webcam and pose tracking | Real landmarks follow movement; camera stops correctly | **PASS** |
| **2** | Squat engine and tempo | Controlled rep trials, tracking-loss and duplicate prevention pass | **PASS** |
| **3A** | Gemini Live API voice connection | Real mic input, backend proxy auth, spoken AI response, clean disconnect | **PASS** |
| **3B.1** | Live Workout Context Bridge | Gemini Live answers live workout questions accurately from actual state | **PASS** |
| **3B.2** | Autonomous Agent & Secure Tool Calling | 8 validated tools, app-enforced confirmation, persistence, and voice integration | **PASS** (User confirmed Phases 0–3B.2 implemented & manually tested) |
| **3C.1** | Coaching Decision Engine | Deterministic coaching rules, prioritization, cooldowns, trends, milestones | **PASS** (Verified and extended in Phase 3C.2) |
| **3C.2** | Real-Time Voice Coaching Delivery | Prioritized spoken coaching queue, lifecycle gating, persisted spoken toggle, existing Gemini Live delivery | **PASS** (Automated suite verified; extended by Phase 3D.1) |
| **3D.1** | Training Profile & Performance Analysis | Deterministic backend `TrainingProfile`, trends, consistency, PR progression, idempotent persistence, profile UI | **PASS** (Automated suite verified; extended by Phase 3D.2.1) |
| **3D.2.1** | Adaptive Workout Recommendation Decision Engine | Deterministic target recommendations, configurable safety rules, scoped approval UI, `POST /api/recommendations/evaluate` | **PASS** (Automated suite verified; extended by Phase 3D.2.2) |
| **3D.2.2 (Step 1)** | Recommendation Lifecycle Schemas & Persistence | Persisted recommendation records (`100` cap), target preference persistence, `appStore` scoped sync | **PASS** (Verified and extended by Step 2) |
| **3D.2.2 (Step 2)** | Recommendation Analytics Engine & API | Pure deterministic analytics, category & time windows, descriptive effectiveness, `POST /api/recommendations/analytics` | **PASS** (Verified and extended by Step 3) |
| **3D.2.2 (Step 3)** | Voice Tools & ConfirmationGate Integration | 5 recommendation voice tools (`13` total), app-enforced confirmation, `voice` resolution sync | **PASS** (Automated suite verified; extended by Step 4) |
| **3D.2.2 (Step 4)** | Recommendation UI Lifecycle & Analytics Integration | Lifecycle cards, duplicate dismissal suppression, analytics dashboard, newest-first history, live `recommendationRevision` sync | **CONDITIONAL PASS** (Typecheck, 150 automated tests across 14 files, and Vite build passed; manual browser checklist A–I pending human run) |
| **3D.2.3 / 4+** | Multi-exercise / Cloud sync / Full UX polish | Beyond Phase 3D.2.2 scope | Pending Phase 3D.2.2 approval |
