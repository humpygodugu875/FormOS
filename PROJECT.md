# FORMOS — Project Vision and Feasibility Specification

## 1. Purpose and agent instructions
FORMOS is a voice-first, computer-vision-powered personal fitness trainer that observes supported movements, converses naturally, manages workouts, remembers individual preferences and performance, and adapts coaching over time.

This document is the persistent product reference for Antigravity. **It is not authorization to implement the entire application.** Implement only the phase explicitly requested by the user. Stop after each phase, report evidence and blockers, and await approval. Do not fabricate functionality or test results. This laboratory is for feasibility testing before ThinkSprint; comply with organizer rules concerning pre-event development and code reuse.

## 2. Product experience
- Conversation is the primary interface; text and manual controls are fallbacks.
- The trainer should understand natural requests, respond aloud, and execute supported application actions.
- Webcam observation provides actual movement measurements rather than imagined visual feedback.
- Personalization persists across sessions: goals, experience, equipment, preferences, workout history, coaching outcomes and personal records (PRs).
- The signature intelligence loop is **Observe → Analyze → Coach → Verify → Remember**.
- The assistant analogy describes interaction style only; FORMOS has its own identity and branding.

## 3. Scope and priorities

### P0 — Feasibility-critical
- Webcam permission, live preview and local MediaPipe pose tracking.
- One supported exercise: bodyweight squat, with reliable repetition counting, angle and tempo measurements.
- Spoken conversation, context awareness and text fallback.
- Validated AI function calling and real application state changes.
- Simultaneous camera, voice and workout operation.
- Persistent profile, workout history and PR calculation.
- Adaptive rest/target suggestions based on actual measurements and user-reported exertion.
- Spoken coaching and measurable before/after tempo verification.
- Diagnostics, tests and understandable documentation.

### P1 — Only after P0 passes
Push-ups, curls, plank tracking, richer workout plans, interruption handling, improved personalization and polished progress charts.

### Future product scope
Broader exercise library, progressive training programs, cloud accounts and synchronization, wearable integrations and richer analytics. Do not implement these during the feasibility experiment.

## 4. Proposed stack (subject to Phase 0 compatibility checks)
| Layer | Preferred choice |
|---|---|
| Frontend | React, Vite, TypeScript |
| UI | Tailwind CSS, Lucide; charts only when needed |
| Shared state | Zustand |
| Vision | MediaPipe Tasks Vision Pose Landmarker, Canvas |
| Primary voice experiment | Gemini Live API, if supported and accessible |
| Voice fallback | Browser speech recognition + Gemini text/function calling + speech synthesis |
| Backend | Minimal Node.js server, server-side API credentials, Zod validation |
| Persistence | LocalStorage or IndexedDB behind a storage interface |
| Tests | Vitest and manual hardware acceptance tests |
| Version control | Git |

Use maintained compatible versions, verified against official documentation. Do not install all dependencies in advance. No custom ML training, vector database or RAG is required for this prototype.

## 5. Architecture and ownership
```text
Camera → Pose engine → Exercise engine → Movement events
Microphone → Voice service → AI service → Validated tool registry
Movement events + Workout state + Memory → Coaching/adaptation engine
Coaching → Speech or approved action → Verification → Memory
```
Deterministic code owns physical measurements, rep counts, timers, records and state transitions. The LLM owns conversational interpretation, explanations and tool selection. It must never directly mutate application state or invent measurements. Tool execution results must be returned before the assistant confirms success.

Suggested modules: `features/camera`, `features/pose`, `features/exercises`, `features/voice`, `features/conversation`, `features/workout`, `features/memory`, `features/diagnostics`, `engines`, `stores`, `services`, `types`, `tests`, `server`, `docs`.

Shared contracts: PoseFrame, ExerciseEvent, MovementMetrics, WorkoutState, CoachingEvent, VoiceCommand, ToolCall, ToolResult, UserProfile, WorkoutSession, PersonalRecord, DiagnosticEvent. Define minimal typed interfaces and expand only when necessary.

## 6. Computer vision and exercise engine
- Explicit camera permission; start/stop controls; release resources on exit.
- Render live video and available 33 pose landmarks with skeletal overlay.
- Track actual inference FPS, processing time, landmark visibility and tracking status.
- Avoid per-frame React renders and overlapping inference; throttle or use workers if justified.
- Process video locally; do not upload raw frames.
- Calculate knee angle from hip, knee and ankle vectors using `acos(dot(a,b)/(norm(a)*norm(b)))`, converted to degrees. Clamp cosine and handle invalid vectors. Use aspect-ratio-corrected image coordinates or appropriate world landmarks.
- Squat states: not ready, standing, descending, lowered, ascending, completed, tracking lost.
- Initial configurable detection thresholds: standing about 160°, lowered about 100°. These are experimental detection thresholds, not universal safety standards.
- Apply smoothing, hysteresis, visibility checks, minimum rep duration, calibration and duplicate prevention. Count only valid standing–lowered–standing cycles. Reset incomplete cycles after tracking loss.
- Measure rep duration, tempo consistency and approximate range of motion. Do not infer injury, fatigue or overall form quality from these alone.

## 7. Conversation and application control
Primary voice experiment: supported Gemini Live audio interaction with tool calling. Timebox setup; if unstable, use turn-based speech recognition, Gemini text API and speech synthesis. Test microphone permissions, listening/speaking states, interruption, mute, stop speaking, echo suppression and push-to-talk. Never claim full-duplex support without testing.

### Trainer behavior
Speak naturally and briefly during exercise. Ask clarifying questions when needed. Use actual stored context and movement events. Never invent records or claim to see movements without reliable data. Confirm tool execution before announcing success. If the user reports pain or dizziness, advise stopping exercise; do not diagnose or encourage exercising through pain.

### Tool registry
Read tools: `get_user_profile`, `get_workout_status`, `get_current_exercise`, `get_recent_movement_metrics`, `get_workout_history`, `get_personal_records`, `get_coaching_history`.
Action tools: `generate_workout_plan`, `start_workout`, `pause_workout`, `resume_workout`, `end_workout`, `change_exercise(exerciseId)`, `update_target_repetitions(count)`, `start_rest_timer(seconds)`, `cancel_rest_timer`, `navigate_to(page)`, `save_user_preference(key,value)`.

Every tool needs a schema, validation, permitted state transitions, execution result and log. Reject unsupported exercises, invalid targets and unreasonable timers. Require confirmation for meaningful intensity changes. Compound commands must report partial failures accurately.

Workout states: idle, planning, ready, active, paused, resting, completed, cancelled. One shared store owns current exercise, set, target, reps, duration, timer, movement metrics and coaching events. Pause/rest prevents counting; ending saves the session once.

## 8. Memory and personalization
Store structured data rather than relying on conversation context alone:
- User profile: name, goals, experience, equipment, preferred duration, exercise and coaching preferences, optional user-reported limitations.
- Workout session: ID, timestamp, exercise, sets, validated reps, duration, tempo, observations, self-reported exertion, completion status.
- Personal records: maximum reps per set, maximum reps per session, supported duration records, completed workouts and consistency. Distinguish record types and update deterministically.
- Coaching memory: observation, cue, before/after measurements, verification outcome and timestamp.
- Conversation memory: relevant preferences and concise summaries only.

Provide view/edit/delete controls. Do not store raw audio or video by default. Reloading must preserve records and allow the assistant to retrieve actual results. Missing data must be acknowledged.

## 9. Adaptive coaching and verification
Use conservative rules to suggest rest, reduced remaining targets, shorter sessions or supported alternatives. Use user-reported exertion rather than treating tempo as proof of fatigue. Require confirmation for meaningful changes and record reasons.

For the signature experiment, collect five valid squat durations, calculate tempo variability, deliver a short cue, then collect five subsequent valid durations. Compare variability using a documented statistic such as standard deviation. Report improved, unchanged, worsened or insufficient data. Save actual measurements; do not force improvement or claim clinical benefits. Apply cooldowns and suppress repetitive coaching.

## 10. Minimal laboratory UI
Use restrained dark navy/charcoal styling, readable typography and minimal decoration. Prioritize functionality over commercial polish.
- Diagnostics: actual camera, pose, voice, API, tools, storage and verification status.
- Live workout: camera overlay, reps, angle, confidence, tempo, timer, voice status and manual controls.
- Conversation lab: transcript, tool calls, arguments, results and state changes.
- Memory: editable profile, history, PRs and coaching observations.
- Verification: before/after metrics, event timeline, errors and exportable technical report.

Build these views only as their corresponding phases are approved. No marketing landing page or authentication is necessary for this experiment.

## 11. Incremental implementation plan
| Phase | Scope | Acceptance gate |
|---|---|---|
| 0 | Environment, compatibility, architecture, minimal project | Install, render, type-check and build succeed; blockers documented |
| 1 | Webcam and pose tracking | Real landmarks follow movement; camera stops correctly |
| 2 | Squat engine and tempo | Controlled rep trials, tracking-loss and duplicate prevention pass |
| 3 | Voice conversation | Actual microphone input and spoken contextual responses |
| 4 | Tool calling and shared workout state | Commands execute real actions; compound requests and errors handled |
| 5 | Core integration | Camera, voice and state work simultaneously without interference |
| 6 | Memory and PRs | Actual sessions survive reload; records computed correctly |
| 7 | Adaptive coaching and verification | Actual before/after measurements and explainable decisions |
| 8 | Reliability testing | Extended operation, failure fallbacks and evidence-based readiness report |

Phase 5 is the preliminary GO/NO-GO gate. Do not spend time on advanced features if core integration fails. Commit a verified Git checkpoint after each phase. Never advance without user approval.

## 12. Testing and proposed targets
Targets are engineering goals, not achieved results:
- At least 90% correctly matched repetitions across controlled trials; record missed and duplicate reps separately.
- At least 15 inference FPS on the intended demo laptop.
- At least 9/10 supported voice requests interpreted correctly and 9/10 supported actions executed correctly.
- No false counts during tracking loss or paused/rest states.
- History and PRs persist after reload.
- Actual coaching verification measurements are available.
- Ten minutes of simultaneous operation without a crash.
- AI/network failure leaves local tracking, manual controls and history functional.

Unit-test angle calculations, state transitions, tracking loss, tool validation, PR calculations, persistence, adaptation and verification. Manual tests require actual camera/microphone access and consenting participants. Use comfortable exercise trials, not maximal exertion. Report untested capabilities explicitly.

## 13. Security and privacy
Keep permanent API keys server-side; use supported short-lived credentials for client live sessions where applicable. Include `.env.example` and ignore real environment files. Validate all tool arguments. Request camera and microphone permissions explicitly and provide stop controls. Minimize personal data and sanitize diagnostic exports.

## 14. Documentation and phase reporting
Maintain README.md, docs/ARCHITECTURE.md, docs/IMPLEMENTATION_PLAN.md, docs/DECISIONS.md and docs/TEST_REPORT.md. Add computer vision, voice AI, memory and jury explanation documents as modules mature.

At the end of every phase report: files changed, architecture decisions, commands executed, actual automated results, manual tests pending, blockers, known limitations, key code explanations, PASS/CONDITIONAL PASS/FAIL and recommended next step. Stop and await approval.

## 15. Final demonstration and decision
User asks aloud to start a short squat workout → application starts tracking → valid reps are counted → coach gives a tempo cue → subsequent reps are measured → user requests rest → real timer starts → workout resumes and ends → session and PRs are saved → user asks for performance → assistant retrieves actual records → reload confirms persistence.

Final recommendation: GO, CONDITIONAL GO or NO-GO based on observed technical evidence, not UI polish. The four-member hackathon team should be able to explain the algorithms, data flow, AI tools, limitations and individual contributions. Actual laptop compatibility, API access, performance and organizer permissions remain to be verified.
