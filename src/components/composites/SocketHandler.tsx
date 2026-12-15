import useStore from "../../utils/store";
import { useEffect, useState, useCallback } from "react";
import { InputModal } from "../sections/modals/InputModal";

import "./styles.css";
import { debounce } from "../../utils/lib";
import { useTranslation } from "react-i18next";

export function SocketHandler() {
  const {
    compilerSocket,
    exercises,
    setShouldBeTested,
    getCurrentExercise,
    currentExercisePosition,
    setOpenedModals,
    refreshSession,
    updateDBSession,
    build,
    runExerciseTests,
    setUser,
    clearCompilationWatchdog,
  } = useStore((state) => ({
    compilerSocket: state.compilerSocket,
    exercises: state.exercises,
    setShouldBeTested: state.setShouldBeTested,
    getCurrentExercise: state.getCurrentExercise,
    currentExercisePosition: state.currentExercisePosition,
    setOpenedModals: state.setOpenedModals,
    refreshSession: state.refreshDataFromAnotherTab,
    updateDBSession: state.updateDBSession,
    build: state.build,
    runExerciseTests: state.runExerciseTests,
    setUser: state.setUser,
    clearCompilationWatchdog: state.clearCompilationWatchdog,
  }));

  const [inputsResponses, setInputsResponses] = useState([] as string[]);
  const [inputs, setInputs] = useState([] as string[]);
  const [shouldWeSend, setShouldWeSend] = useState(false);
  const [nextAction, setNextAction] = useState("");
  const { t } = useTranslation();

  const debouncedStore = useCallback(
    debounce(async () => {
      await updateDBSession();
    }, 2000),
    []
  );

  useEffect(() => {
    if (!compilerSocket) return;
    compilerSocket.on("file_change", async (data: any) => {
      const current = getCurrentExercise();
      const fullpath = data.logs;

      const doesCurrentStepChange = fullpath.includes(current.path);

      debouncedStore();

      if (!doesCurrentStepChange) return;
      setShouldBeTested(true);
    });

    compilerSocket.on("session-refreshed", function (data: any) {
      const _session = data.logs[0];

      setOpenedModals({ login: false });
      refreshSession({
        newToken: _session.rigobot.key,
        newTabHash: _session.tabHash,
        newBCToken: _session.token,
      });
      setUser(_session);
    });
  }, [compilerSocket]);

  useEffect(() => {
    if (!compilerSocket) return;
    compilerSocket.on("reload", (data: any) => {
      data;
      window.location.reload();
    });

    compilerSocket.on("ask", async ({ inputs, nextAction }: any) => {
      clearCompilationWatchdog();
      setInputs(inputs);
      if (nextAction) {
        setNextAction(nextAction);
      }
    });
  }, [currentExercisePosition, exercises, compilerSocket]);

  useEffect(() => {
    if (!compilerSocket) return;
    if (inputsResponses.length === 0) return;

    // build and runExerciseTests may await a consumables check before emitting
    // "build"/"test": wait for them so "input" is still sent after. The finally
    // keeps sending "input" and clearing the answers even if they fail.
    const emitResponses = async () => {
      try {
        if (nextAction === "build") {
          await build(t("Running..."), inputsResponses);
        }

        if (nextAction === "test") {
          await runExerciseTests(
            {
              targetButton: "feedback",
              toast: true,
            },
            inputsResponses
          );
        }
      } finally {
        compilerSocket.emit("input", {
          inputs: inputsResponses,
          exerciseSlug: exercises[Number(currentExercisePosition)].slug,
        });

        setInputsResponses([]);
      }
    };

    if (shouldWeSend) {
      void emitResponses();
      setShouldWeSend(false);
    }
  }, [shouldWeSend, compilerSocket]);

  const handleCancel = () => {
    setInputsResponses((prev) => [...prev, ""]);
    const newInputs = inputs.slice(1);
    setInputs(newInputs);

    if (newInputs.length === 0) {
      setShouldWeSend(true);
    }
  };

  const handleInputSubmit = (value: string) => {
    setInputsResponses((prev) => [...prev, value]);
    const newInputs = inputs.slice(1);
    setInputs(newInputs);

    if (newInputs.length === 0) {
      setShouldWeSend(true);
    }
  };

  return (
    <>
      {inputs.length > 0 && (
        <InputModal
          name={inputs[0]}
          onCancel={handleCancel}
          onSubmit={handleInputSubmit}
        />
      )}
    </>
  );
}
