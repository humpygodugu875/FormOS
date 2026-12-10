# Phase 1 Implementation Plan — Computer Vision & Pose Tracking

**Scope boundary**: Webcam permissions, live `<video>` preview, local MediaPipe `PoseLandmarker` inference, 33-landmark skeletal `<canvas>` overlay, performance/confidence telemetry, and clean resource shutdown. **Out of scope for Phase 1**: squat rep counting/angle engine (Phase 2), voice AI/Gemini (Phase 3), tool calling (Phase 4), workout memory (Phase 6).

---

## 1. Existing Architecture Inspection

- **Frontend shell**: [src/App.tsx](file:///c:/Users/DELL/Documents/FORMOS/src/App.tsx) currently renders [Phase0StatusView.tsx](file:///c:/Users/DELL/Documents/FORMOS/src/features/diagnostics/Phase0StatusView.tsx) backed by Zustand store [appStore.ts](file:///c:/Users/DELL/Documents/FORMOS/src/stores/appStore.ts).
- **Contracts already defined in [contracts.ts](file:///c:/Users/DELL/Documents/FORMOS/src/types/contracts.ts)**:
  - `PoseLandmark` (`x`, `y`, `z`, `visibility?`)
  - `PoseFrame` (`timestampMs`, `landmarks`, `worldLandmarks?`, `trackingOk`, `inferenceMs`, `fps`)
  - `DiagnosticEvent` (`subsystem: 'camera' | 'pose' | ...`, `level`, `message`)
- **Planned Phase 1 module layout**:
  - `src/features/camera/` — `useCameraStream.ts` (permission handling, stream start/stop, device cleanup, error classification) and `CameraPreviewPanel.tsx` (video + canvas overlay + explicit Start/Stop controls).
  - `src/features/pose/` — `poseLandmarkerService.ts` (MediaPipe initialization, GPU→CPU delegate fallback, `.close()` lifecycle) and `poseRenderer.ts` (Canvas 2D landmark & skeleton drawing without React re-renders).
  - `src/stores/poseStore.ts` (or throttled telemetry slice in `appStore.ts`) — exposes low-frequency status (`cameraStatus`, `poseEngineStatus`, `fps`, `inferenceMs`, `avgVisibility`, `trackingOk`, `lastError`) to UI diagnostics.

---

## 2. MediaPipe Compatibility with Existing Stack

| Package / Runtime | Existing Version | Phase 1 Compatibility Notes |
|---|---|---|
| `@mediapipe/tasks-vision` | `1.3.0` (to install in Phase 1) | Pure ESM/TypeScript browser SDK with built-in `.d.ts` definitions; compatible with React `19.3.1` and TypeScript `7.0.2`. |
| Vite | `8.4.2` | Vite/Rolldown does not bundle MediaPipe's dynamic string-fetched `.wasm` files from `node_modules`. Serve WASM files from Vite `public/wasm/` so `vite build` copies them verbatim to `dist/wasm/`. |
| React | `19.3.1` (`<StrictMode>`) | StrictMode double-invokes `useEffect` in dev. Async `PoseLandmarker.createFromOptions()` must check an `isDisposed` / `cancelled` flag and immediately `.close()` if unmounted mid-load. |

---

## 3. WASM & Model Asset Configuration

1. **Local WASM assets (recommended over CDN for deterministic Vite builds & offline lab reliability)**:
   - Copy `node_modules/@mediapipe/tasks-vision/wasm/*` into `public/wasm/` (or automate via a `postinstall` / setup script — keeping versions strictly locked to the installed `@mediapipe/tasks-vision` package to prevent WebAssembly magic-word errors).
   - Resolve via `FilesetResolver.forVisionTasks('/wasm')`.
2. **Pose Landmarker model file (`.task`)**:
   - Use `pose_landmarker_lite.task` (float16) stored in `public/models/pose_landmarker_lite.task` (with explicit error diagnostics if the model file is missing or fails to load, rather than silent failure).
3. **Hardware delegate strategy**:
   - Attempt `delegate: 'GPU'` first (`runningMode: 'VIDEO'`, `numPoses: 1`).
   - If WebGL/GPU initialization fails on a host device, log a diagnostic warning and fall back to `delegate: 'CPU'`.

---

## 4. Camera & Pose Tracking Lifecycle

```text
idle
  └─[User clicks Start Camera]──▶ requesting_permission
        ├─[Permission denied / No device / In use]──▶ error (classified message, no active stream)
        └─[MediaStream acquired]──▶ active (video.play() + readyState >= 2)
              └─[PoseLandmarker ready]──▶ rAF loop:
                    1. Skip if video.currentTime === lastVideoTime or inferenceRunning === true
                    2. Enforce monotonic timestampMs > lastTimestampMs (performance.now())
                    3. poseLandmarker.detectForVideo(video, timestampMs)
                    4. Draw video frame/overlay on Canvas 2D (no React setState per frame)
                    5. Update throttled telemetry store every ~200ms (or on trackingOk state flip)
  └─[User clicks Stop Camera OR component unmounts]──▶
        1. cancelAnimationFrame(rafId)
        2. stream.getTracks().forEach(track => track.stop())
        3. video.srcObject = null
        4. poseLandmarker.close() (on unmount/engine teardown)
        5. Clear canvas & reset telemetry to idle
```

Key invariants:
- **Zero per-frame React re-renders**: Canvas overlay is updated imperatively in `requestAnimationFrame`.
- **No overlapping inference**: Guard `isInferring` prevents queuing concurrent calls.
- **Strict monotonic timestamps**: Required by MediaPipe `VIDEO` mode (`timestampMs = Math.max(performance.now(), lastTimestampMs + 0.01)`).
- **Zero frame uploads**: All video frames and landmarks remain strictly in browser memory.

---

## 5. Performance & Tracking-Confidence Measurements

Tracked on a rolling window (e.g., last 30 frames) and surfaced in the Phase 1 Diagnostics & Live View at ~5 Hz:

1. **Inference latency (`inferenceMs`)**: `t1 - t0` around `detectForVideo()`.
2. **Effective inference FPS (`fps`)**: `1000 / avgFrameDeltaMs` across processed video frames (target `>= 15` FPS per `PROJECT.md` Section 12).
3. **Landmark visibility & tracking status (`trackingOk`, `avgVisibility`)**:
   - Key body landmarks inspected: nose (`0`), shoulders (`11`, `12`), hips (`23`, `24`), knees (`25`, `26`), ankles (`27`, `28`).
   - `trackingOk = true` only when `landmarks.length === 33` and minimum/mean visibility across core lower/upper-body landmarks meets a configurable threshold (e.g., `>= 0.5`).
   - Transitioning `trackingOk: true → false` logs a `tracking_lost` diagnostic event and displays a clear UI badge.

---

## 6. Phase 1 Test Cases (Automated Unit + Manual Hardware Acceptance)

### Automated Unit Tests (Vitest — `tests/phase1.pose.test.ts`)
1. **Camera error classification**: Maps `NotAllowedError`, `NotFoundError`, `NotReadableError`, and generic `Error` into deterministic user-facing messages and diagnostic codes.
2. **Tracking-confidence evaluator**:
   - Full 33 landmarks with high visibility (`>= 0.7`) → `trackingOk: true`.
   - Empty landmarks (`[]`) or missing/occluded lower-body landmarks (`visibility < 0.5`) → `trackingOk: false`.
3. **Monotonic timestamp & FPS/latency metrics aggregator**:
   - Ensures non-decreasing `performance.now()` timestamps produce strictly increasing values passed to `detectForVideo`.
   - Verifies rolling average `inferenceMs` and `fps` calculation on deterministic synthetic frame timings.
4. **Lifecycle teardown / cleanup helper**:
   - Mock `MediaStream` tracks (`stop` spy), mock `HTMLVideoElement` (`srcObject`), and mock `PoseLandmarker` (`close` spy) verify all tracks are stopped, `srcObject` is nulled, `cancelAnimationFrame` is called, and `close()` runs exactly once.

### Manual Hardware Acceptance Tests (Real Webcam Required)
1. **Permission denied**: Deny browser camera permission → clear error UI, no crash, retryable after permission reset.
2. **Live tracking & overlay**: Allow webcam → live video + 33-landmark skeleton renders smoothly on canvas; `fps >= 15` observed; moving side-to-side / stepping back moves overlay in sync.
3. **Tracking loss & recovery**: Step out of frame or cover lens → `trackingOk` flips to `false` with `tracking_lost` warning; step back in → recovers cleanly without reload.
4. **Clean shutdown**: Click **Stop Camera** → webcam hardware LED turns off (`track.readyState === 'ended'`), canvas clears, inference stops (`fps === 0`).
