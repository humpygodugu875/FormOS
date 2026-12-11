import { useCallback, useEffect, useRef } from 'react';
import { useAppStore } from '../../stores/appStore';
import { createDefaultActionExecutor, type ActionExecutor } from '../agent/actionExecutor';
import { WorkoutContextBridge } from '../agent/workoutContextBridge';
import { VoiceCoachingDispatcher } from './voiceCoachingDispatcher';
import { VoiceSessionManager } from './voiceSessionManager';

/**
 * React hook owning VoiceSessionManager, ActionExecutor, ConfirmationGate transcript
 * evaluation, tab-unload cleanup, and the non-rendering WorkoutContextBridge subscription.
 */
export function useVoiceConnection() {
  const {
    voiceStatus,
    voiceError,
    voiceTranscript,
    agentActivity,
    pendingConfirmation,
    toolLogs,
    setVoiceStatus,
    setVoiceError,
    setVoiceTranscript,
    setAgentActivity,
    setPendingConfirmation,
    addToolLog,
    addDiagnostic,
  } = useAppStore();

  const managerRef = useRef<VoiceSessionManager | null>(null);
  const bridgeRef = useRef<WorkoutContextBridge | null>(null);
  const executorRef = useRef<ActionExecutor | null>(null);
  const coachingDispatcherRef = useRef<VoiceCoachingDispatcher | null>(null);

  if (!executorRef.current) {
    executorRef.current = createDefaultActionExecutor(() => useAppStore.getState());
  }

  if (!managerRef.current) {
    managerRef.current = new VoiceSessionManager({
      onStateChange: (nextVoiceState) => {
        setVoiceStatus(nextVoiceState);
        if (nextVoiceState === 'listening') {
          const pending = executorRef.current?.getConfirmationGate().getPending();
          setAgentActivity(pending ? 'confirming_action' : 'listening');
        } else if (nextVoiceState === 'speaking') {
          setAgentActivity('thinking');
        } else if (nextVoiceState === 'disconnected' || nextVoiceState === 'error') {
          executorRef.current?.getConfirmationGate().cancelPending();
          setPendingConfirmation(null);
          setAgentActivity('idle');
        }
      },
      onErrorChange: setVoiceError,
      onTranscriptUpdate: setVoiceTranscript,
      onUserSpeechTurn: (text, finished) => {
        const gate = executorRef.current?.getConfirmationGate();
        if (!gate) return;
        const outcome = gate.evaluateUserTranscript(text, finished);
        const pending = gate.getPending();
        if (!pending) {
          setPendingConfirmation(null);
        } else {
          setPendingConfirmation({
            id: pending.id,
            toolName: pending.toolName,
            summary: pending.summary,
            expiresAtMs: pending.expiresAtMs,
          });
        }
        if (outcome === 'confirmed') {
          addDiagnostic({
            subsystem: 'tools',
            level: 'info',
            message: `User confirmed pending action (${pending?.toolName ?? 'action'}).`,
          });
        } else if (outcome === 'cancelled') {
          addDiagnostic({
            subsystem: 'tools',
            level: 'info',
            message: 'Pending action confirmation cancelled or cleared by user speech.',
          });
        }
      },
      onToolCall: async (call) => {
        setAgentActivity('requesting_action');
        addDiagnostic({
          subsystem: 'tools',
          level: 'info',
          message: `Gemini requested tool "${call.name}".`,
        });

        setAgentActivity('executing_action');
        const executor = executorRef.current!;
        const result = await executor.executeAsync(call.name, call.args);

        addToolLog({
          toolName: call.name,
          success: result.success,
          message: result.message,
          code: result.success ? undefined : result.code,
        });

        if (result.success) {
          setAgentActivity('action_completed');
          addDiagnostic({
            subsystem: 'tools',
            level: 'info',
            message: `Tool "${call.name}" succeeded: ${result.message}`,
          });
        } else if (result.code === 'CONFIRMATION_REQUIRED') {
          setAgentActivity('confirming_action');
          addDiagnostic({
            subsystem: 'tools',
            level: 'warn',
            message: `Confirmation required for "${call.name}".`,
          });
        } else {
          setAgentActivity('action_failed');
          addDiagnostic({
            subsystem: 'tools',
            level: 'warn',
            message: `Tool "${call.name}" failed (${result.code}): ${result.message}`,
          });
        }

        // Flush fresh context immediately after mutating/checked actions.
        bridgeRef.current?.evaluate(true);
        return result;
      },
      onToolCancel: (ids) => {
        addDiagnostic({
          subsystem: 'tools',
          level: 'warn',
          message: `Cancelled ${ids.length} pending tool call(s).`,
        });
      },
      onDiagnostic: (level, message) => addDiagnostic({ subsystem: 'voice', level, message }),
    });
  }

  if (!bridgeRef.current) {
    bridgeRef.current = new WorkoutContextBridge({
      throttleMs: 600,
      getSource: () => useAppStore.getState(),
      onPublish: (context) => {
        const sent = managerRef.current?.sendWorkoutContext(context) ?? false;
        if (sent) {
          useAppStore.getState().setLastPublishedWorkoutContext(context);
        }
      },
    });
  }

  if (!coachingDispatcherRef.current) {
    coachingDispatcherRef.current = new VoiceCoachingDispatcher({
      sendCue: (cue) => managerRef.current?.sendCoachingCue(cue) ?? false,
      interruptPlayback: () => managerRef.current?.interruptAudioPlayback(),
      onDelivered: (event) => {
        useAppStore.getState().setLastSpokenCoachingEvent(event);
        addDiagnostic({
          subsystem: 'voice',
          level: 'info',
          message: `Spoken coaching cue delivered [${event.type}].`,
        });
      },
      onDiagnostic: (level, message) => addDiagnostic({ subsystem: 'voice', level, message }),
    });
  }

  // Subscribe to Zustand store outside React rendering for ContextBridge & VoiceCoachingDispatcher.
  useEffect(() => {
    const bridge = bridgeRef.current;
    const dispatcher = coachingDispatcherRef.current;
    if (!bridge || !dispatcher) return;

    const initialState = useAppStore.getState();
    dispatcher.syncLifecycle({
      sessionId: initialState.workoutSessionId,
      workoutStatus: initialState.workout.status,
      spokenCoachingEnabled: initialState.spokenCoachingEnabled,
      voiceStatus: initialState.voiceStatus,
    });

    const unsubscribe = useAppStore.subscribe((state, prevState) => {
      const contextChanged =
        state.cameraStatus !== prevState.cameraStatus ||
        state.poseTelemetry.trackingStatus !== prevState.poseTelemetry.trackingStatus ||
        state.squatSnapshot !== prevState.squatSnapshot ||
        state.workout.status !== prevState.workout.status ||
        state.workoutSessionId !== prevState.workoutSessionId ||
        state.squatSessionStartedAtMs !== prevState.squatSessionStartedAtMs ||
        state.squatSessionEndedAtMs !== prevState.squatSessionEndedAtMs ||
        state.squatSessionEpoch !== prevState.squatSessionEpoch ||
        state.workout.exerciseId !== prevState.workout.exerciseId;

      if (contextChanged) {
        bridge.evaluate(false);
      }

      const coachingLifecycleChanged =
        state.workoutSessionId !== prevState.workoutSessionId ||
        state.workout.status !== prevState.workout.status ||
        state.spokenCoachingEnabled !== prevState.spokenCoachingEnabled ||
        state.voiceStatus !== prevState.voiceStatus;

      if (coachingLifecycleChanged) {
        dispatcher.syncLifecycle({
          sessionId: state.workoutSessionId,
          workoutStatus: state.workout.status,
          spokenCoachingEnabled: state.spokenCoachingEnabled,
          voiceStatus: state.voiceStatus,
        });
      }

      if (
        state.coachingLatestEvent !== prevState.coachingLatestEvent &&
        state.coachingLatestEvent !== null
      ) {
        dispatcher.enqueue(state.coachingLatestEvent);
      }
    });

    return () => {
      unsubscribe();
      bridge.stop();
      dispatcher.clearQueue();
    };
  }, []);

  useEffect(() => {
    const bridge = bridgeRef.current;
    if (!bridge) return;

    const isVoiceConnected =
      voiceStatus === 'connected' ||
      voiceStatus === 'listening' ||
      voiceStatus === 'speaking';

    if (isVoiceConnected) {
      bridge.start(true);
    } else if (voiceStatus === 'disconnected' || voiceStatus === 'error') {
      bridge.stop();
    }
  }, [voiceStatus]);

  useEffect(() => {
    const manager = managerRef.current;
    if (!manager) return;

    const handleBeforeUnload = () => {
      bridgeRef.current?.stop();
      void manager.disconnect();
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      bridgeRef.current?.stop();
      void manager.disconnect();
    };
  }, []);

  const connect = useCallback(() => {
    return managerRef.current?.connect() ?? Promise.resolve(false);
  }, []);

  const reconnect = useCallback(() => {
    return managerRef.current?.reconnect() ?? Promise.resolve(false);
  }, []);

  const disconnect = useCallback(() => {
    bridgeRef.current?.stop();
    executorRef.current?.getConfirmationGate().cancelPending();
    setPendingConfirmation(null);
    return managerRef.current?.disconnect() ?? Promise.resolve();
  }, [setPendingConfirmation]);

  const confirmPendingAction = useCallback(() => {
    const gate = executorRef.current?.getConfirmationGate();
    if (!gate) return;
    const confirmed = gate.grantConfirmation(pendingConfirmation?.id);
    if (confirmed) {
      addDiagnostic({
        subsystem: 'tools',
        level: 'info',
        message: `Manual UI confirmation granted for "${confirmed.toolName}".`,
      });
    }
  }, [addDiagnostic, pendingConfirmation?.id]);

  const cancelPendingAction = useCallback(() => {
    executorRef.current?.getConfirmationGate().cancelPending();
    setPendingConfirmation(null);
    setAgentActivity(voiceStatus === 'listening' ? 'listening' : 'idle');
  }, [setAgentActivity, setPendingConfirmation, voiceStatus]);

  return {
    voiceStatus,
    voiceError,
    voiceTranscript,
    agentActivity,
    pendingConfirmation,
    toolLogs,
    connect,
    reconnect,
    disconnect,
    confirmPendingAction,
    cancelPendingAction,
  };
}
