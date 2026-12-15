/* eslint-disable @typescript-eslint/no-explicit-any */
import { describeError } from "./logging";
import { createSaveStatusTracker } from "./fileSaveStatus";

// import io from "socket.io-client";

import TagManager from "react-gtm-module";
import { create } from "zustand";
import {
  changeSidebarVisibility,
  startChat,
  disconnected,
  getHost,
  getParamsObject,
  fillReadmePlaceholders,
  debounce,
  type DebouncedFunction,
  removeSpecialCharacters,
  ENVIRONMENT,
  getEnvironment,
  setQueryParams,
  MissingRigobotAccountError,
  countConsumables,
  hasAiCompilations,
  removeParam,
  reportDataLayer,
  remakeMarkdown,
  correctLanguage,
  convertUrlToBase64,
  playEffect,
  // FASTAPI_HOST,
  removeFrontMatter,
  getSlugFromPath,
  ensureMinDuration,
  resolveCourseTitle,
  isWebStudentEnvironment,
  isWebTelemetryEnvironment,
  // getMainIndex,
} from "./lib";
import {
  IStore,
  TAgent,
  TAppLoadingError,
  TApprovedSolutionFile,
  TExercise,
  TMode,
  TParamsActions,
  TPossibleParams,
  TSyncNotification,
  TSyncNotificationStatus,
  TLanguageTranslation,
  TTranslationStatus,
} from "./storeTypes";
import toast from "react-hot-toast";
import { getStatus } from "../managers/socket";
import {
  DEV_MODE,
  RIGOBOT_EVALUATION_TIMEOUT_MS,
  RIGOBOT_HOST,
} from "./lib";
import { EventProxy } from "../managers/EventProxy";
import { FetchManager } from "../managers/fetchManager";
import {
  useConsumableCall,
  createSession,
  getConsumables,
  getSession,
  updateSession,
  isPackageAuthor,
  fetchLearnpackPackageInfo,
} from "./apiCalls";
import TelemetryManager, {
  TStep,
  submitTelemetryToRigobotViaBeacon,
  fetchTelemetryWithStatus,
} from "../managers/telemetry";
import { TTelemetryFetchStatus } from "./storeTypes";

let telemetryLifecycleListenersRegistered = false;
import { RigoAI } from "../components/Rigobot/AI";
import { svgs } from "../assets/svgs";
import { Notifier } from "../managers/Notifier";
import { LocalStorage } from "../managers/localStorage";
import {
  fetchSyncNotifications,
  dismissSyncNotification as dismissSyncNotificationAPI,
  acceptSyncNotification as acceptSyncNotificationAPI,
  SyncNotificationError,
} from "./syncNotifications";
import i18n, { syncUiLanguage } from "./i18n";
import { eventBus } from "@/managers/eventBus";
import { synchronizeLessonFiles } from "./creator";
import { needsCloudCompiler } from "./lessonKind";

type TFile = {
  name: string;
  hidden: boolean;
};

const HOST = getHost();

/**
 * True while ensureAiCompilations is re-fetching the balance. A Run or Test click
 * that arrives meanwhile is ignored, so a double click doesn't compile twice.
 */
let consumablesCheckInFlight = false;

/** Debounce delay (ms) for persisting file content to bucket in creator mode. */
const BUCKET_SAVE_DEBOUNCE_MS = 1500;

/** Per-file debounced savers: key = `${slug}:${filename}`. Used only in creator mode. */
const debouncedBucketSavers = new Map<
  string,
  DebouncedFunction<[string, string, string]>
>();

/** Mirrors each file's bucket save into the store so the editor can show it. */
const saveStatusTracker = createSaveStatusTracker((key, status) => {
  const { fileSaveStatus } = useStore.getState();
  if (fileSaveStatus[key] === status) return;
  useStore.setState({ fileSaveStatus: { ...fileSaveStatus, [key]: status } });
});

function debouncedSaveFileContent(
  slug: string,
  filename: string,
  content: string,
  waitMs = BUCKET_SAVE_DEBOUNCE_MS
) {
  const key = `${slug}:${filename}`;
  saveStatusTracker.begin(key);
  if (!debouncedBucketSavers.has(key)) {
    debouncedBucketSavers.set(
      key,
      debounce(
        (s: string, fn: string, c: string) => {
          saveStatusTracker.run(key, () => FetchManager.saveFileContent(s, fn, c));
        },
        waitMs
      )
    );
  }
  debouncedBucketSavers.get(key)!(slug, filename, content);
}

export function flushPendingBucketSaves() {
  for (const saver of debouncedBucketSavers.values()) {
    saver.flush();
  }
}

// const chatSocket = io(`${FASTAPI_HOST}`);

// chatSocket.on("connect", () => {
//   console.debug("connected to chat socket at ", FASTAPI_HOST);
// });
// chatSocket.on("disconnect", () => {
//   console.debug("disconnected from chat socket at ", FASTAPI_HOST);
// });

const defaultParams = getParamsObject() as TPossibleParams;

/**
 * Merges exercises from config with exercises from session.
 * Preserves current metadata (files, translations, etc.) but restores 'done' status from session.
 * 
 * @param currentExercises - Exercises from config.json (fresh metadata)
 * @param sessionExercises - Exercises from session.config_json (with done status)
 * @returns Merged exercises with fresh metadata and preserved done status
 */
const mergeExercisesWithSession = (
  currentExercises: TExercise[],
  sessionExercises: TExercise[]
): TExercise[] => {
  return currentExercises.map(currentEx => {
    const sessionEx = sessionExercises.find(
      (ex: TExercise) => ex.slug === currentEx.slug
    );
    return {
      ...currentEx,
      done: sessionEx?.done ?? currentEx.done ?? false,
      approved_solution_files:
        sessionEx?.approved_solution_files ?? currentEx.approved_solution_files,
    };
  });
};

/**
 * Detects if the exercise has code files that can be executed/compiled
 * @param isBuildable - Flag from store indicating if exercise has executable code
 * @returns true if exercise has code files
 */
const hasCodeFiles = (isBuildable: boolean | undefined): boolean => {
  return isBuildable === true;
};

/**
 * Cleans code_challenge_proposal blocks from content, except those in GENERATING state
 * @param content - Markdown content to clean
 * @returns Object with cleaned content and flag indicating if proposals were found
 */
const cleanCodeChallengeProposals = (content: string): {
  cleaned: string;
  hadProposals: boolean;
} => {
  // Regex to detect and remove code_challenge_proposal blocks
  // IMPORTANT: Does NOT remove blocks in GENERATING state (contain "GENERATING(" marker)
  // Pattern explanation:
  // - Captures optional newlines before/after the block
  // - Matches ```code_challenge_proposal
  // - Negative lookahead (?![\s\S]*?GENERATING\() to exclude GENERATING blocks
  // - Matches content until closing ```
  const codeProposalRegex =
    /(\r?\n)?```code_challenge_proposal(?![\s\S]*?GENERATING\()[\s\S]*?```(\r?\n)?/g;

  const hadProposals = codeProposalRegex.test(content);
  const cleaned = content.replace(codeProposalRegex, "");

  return { cleaned, hadProposals };
};

/**
 * Requests backend to remove code_challenge_proposals from all README files
 * This is a background operation that doesn't block the UI
 * @param slug - Exercise slug
 * @param courseSlug - Course slug
 */
const removeCodeChallengeProposalsFromBackend = async (
  slug: string,
  courseSlug: string
): Promise<void> => {
  try {
    const response = await fetch(
      `${FetchManager.HOST}/exercise/${slug}/remove-code-proposals`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ courseSlug }),
      }
    );

    if (!response.ok) {
      const error = await response.json();
      console.error("❌ Failed to remove proposals from backend:", error);
      return;
    }

    const result = await response.json();
    console.log("✅ Code challenge proposals removed from backend:", result.message);
  } catch (error) {
    console.error("❌ Error removing proposals from backend:", error);
    // Don't show error to user, just log for debugging
  }
};

/**
 * Post-start setup shared between startTelemetry (happy path) and proceedWithTelemetry
 * (student continues after timeout / server error). Registers lifecycle and struggle
 * listeners and emits the initial open_step event.
 */
function _afterTelemetryStarted(
  agent: TAgent,
  steps: TStep[],
  skipDuplicateBootstrap: boolean,
  setOpenedModals: IStore["setOpenedModals"],
  registerTelemetryEvent: IStore["registerTelemetryEvent"],
  currentExercisePosition: IStore["currentExercisePosition"]
) {
  if (agent === "cloud" && !telemetryLifecycleListenersRegistered) {
    telemetryLifecycleListenersRegistered = true;

    const onVisibility = () => {
      if (document.hidden) {
        void TelemetryManager.submit();
      } else {
        void TelemetryManager.refreshFromServerIfStale();
      }
    };

    let unloadBeaconSent = false;
    const onUnload = () => {
      if (unloadBeaconSent) return;
      unloadBeaconSent = true;
      submitTelemetryToRigobotViaBeacon();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
  }

  if (!skipDuplicateBootstrap) {
    TelemetryManager.registerListener("compile_struggles", (stepIndicators) => {
      console.log(stepIndicators, "In compile struggles");
    });
    TelemetryManager.registerListener("test_struggles", (stepIndicators) => {
      if (
        stepIndicators.metrics.streak_test_struggle === 3 ||
        stepIndicators.metrics.streak_test_struggle === 9 ||
        stepIndicators.metrics.streak_test_struggle >= 15
      ) {
        setOpenedModals({ testStruggles: true });
      }
    });
    TelemetryManager.registerListener("quiz_struggles", (stepIndicators) => {
      if (
        stepIndicators.metrics.streak_quiz_struggles === 3 ||
        stepIndicators.metrics.streak_quiz_struggles === 9 ||
        stepIndicators.metrics.streak_quiz_struggles >= 15
      ) {
        setOpenedModals({ quizStruggles: true });
      }
    });

    const openingPosition = Number(currentExercisePosition);
    if (typeof openingPosition === "number" && !isNaN(openingPosition)) {
      registerTelemetryEvent("open_step", {
        step_slug: steps[openingPosition].slug,
        step_position: steps[openingPosition].position,
      });
    } else {
      console.error(
        "Current exercise position is not a number, telemetry won't start, open_step not registered"
      );
    }
  }
}

const useStore = create<IStore>((set, get) => ({
  language: defaultParams.language || "en",
  mustLoginMessageKey: "you-must-login-message",
  learnpackPurposeId: defaultParams.purpose || 26,
  exercises: [],
  currentContent: "",
  targetButtonForFeedback: "feedback" as "feedback",
  dialogData: {
    message: "",
    format: "md" as "md",
  },
  testingEnvironment: "auto",
  maxQuizRetries: 3,
  userConsumables: {
    ai_compilation: 0,
    ai_conversation_message: 0,
    ai_generation: 0,
  },
  chatSocket: null,
  currentExercisePosition: defaultParams.currentExercise || 0,
  chatInitialMessage:
    "Hello! I'm **Rigobot**, your friendly **AI Mentor**! \n\n I can help you if you feel stuck, ask me anything about this exercise!",
  conversationIdsCache: {},
  lessonTitle: "",
  rigoContext: {
    context: "",
    userMessage: "",
    performTests: false,
    aiMessage: "",
  },
  isCompiling: false,
  compilationWatchdog: null as ReturnType<typeof setTimeout> | null,
  evaluationRescue: null as (() => Promise<boolean>) | null,
  serviceError: false,
  showSidebar: false,
  user_id: null,
  hasSolution: false,
  shouldBeTested: false,
  status: "",
  agent: "cloud" as TAgent,
  showFeedback: false,
  token: "",
  bc_token: "",
  packageId: null as string | null,
  packageIdSlug: null as string | null,
  buildbuttonText: {
    text: "see-terminal-output",
    className: "",
  },
  isCreator: false,
  theme: "light",
  isIframe: false,
  tabHash: "",
  sessionKey: "",
  lastState: "",
  isRigoOpened: false,
  editingContent: "",
  editorTabs: [],
  fileLoadNotFoundByLesson: {},
  fileSaveStatus: {},
  lessonSyncInProgress: null,
  pendingTranslations: [] as TLanguageTranslation[],
  feedbackbuttonProps: {
    text: "test-and-send",
    className: "",
  },
  // History management state
  historyVersion: "0",
  canUndo: false,
  canRedo: false,
  isUndoRedoInProgress: false,
  assessmentConfig: {
    maxRetries: 3,
  },
  mode: "student" as TMode,
  configObject: {
    currentExercise: "",
    config: {
      intro: "",
      grading: "",
      slug: "",
      editor: {
        agent: "",
      },
      title: {},
      warnings: {},
      testingEnvironment: "auto",
    },
    exercises: [],
  },
  terminalShouldShow: false,
  videoTutorial: "",
  compilerSocket: null,
  showVideoTutorial: false,
  exerciseMessages: {},
  host: HOST,
  openedModals: {
    chat: true,
    login: false,
    video: false,
    reset: false,
    session: false,
    rigobotInvite: false,
    testStruggles: false,
    addVideoTutorial: false,
    teacherOnboarding: false,
    community: false,
  },
  teacherOnboardingClosed: false,
  activeTab: 0,
  lastTestResult: {
    // @ts-ignore
    status: "",
    logs: "",
  },
  authentication: {
    mandatory: false,
  },
  // @ts-ignore
  environment: "localhost",
  sidebar: {},
  syllabus: {
    lessons: [],
  },
  syncNotifications: [] as TSyncNotification[],

  // setters
  start: () => {
    if (window.location.hash.includes('=')) {
      const hashParams = window.location.hash.substring(1);
      const fixedParams = hashParams.replace(/\?/g, '&');
      const urlParams = new URLSearchParams(fixedParams);
      const paramsObject: Record<string, string> = {};

      for (const [key, value] of urlParams.entries()) {
        paramsObject[key] = value;
      }

      if (Object.keys(paramsObject).length > 0) {
        setQueryParams(paramsObject as TPossibleParams);
        window.location.hash = '';
      }
    }

    set({ appReady: false, appLoadingError: null, appLoadStartTime: Date.now() });

    const {
      fetchExercises,
      fetchReadme,
      checkParams,
      checkLoggedStatus,
      figureEnvironment,
      startTelemetry,
      getOrCreateActiveSession,
      initRigoAI,
      getSyllabus,
      initCompilerSocket,
      getSyncNotifications,
      // environment,
    } = get();
    figureEnvironment()
      .then(() => {
        return checkLoggedStatus({ startConversation: true });
      })
      .then(() => {
        const { environment: env, token: rigobotToken } = get();
        if (env === "creatorWeb" && !rigobotToken) {
          void ensureMinDuration(get().appLoadStartTime).then(() => set({ appReady: true }));
        }
        return fetchExercises();
      })
      .then(() => checkParams({ justReturn: false }))
      .then((params: TPossibleParams) => {
        if (!params.currentExercise) {
          return fetchReadme();
        }
      })
      .then(() => {
        initCompilerSocket();
      })
      .then(() => {
        RigoAI.load();
      })
      .then(() => {
        getOrCreateActiveSession();
        startTelemetry();
        initRigoAI();
        getSyllabus();
        // Load sync notifications if in creatorWeb environment
        // Get updated environment after figureEnvironment() has run
        const { environment: currentEnvironment } = get();
        if (currentEnvironment === "creatorWeb") {
          getSyncNotifications();
        }
      })
      .catch((error) => {
        console.error("start(): unhandled error in boot chain", error);
        set({
          appReady: false,
          appLoadingError: {
            titleKey: "app-loading-error-title",
            descriptionKey: "app-loading-error-description",
            actions: [{ label: "app-loading-retry", action: () => get().start(), style: "primary" as const }],
          },
        });
      });
  },

  initCompilerSocket: async (testingEnvironment?: "auto" | "cloud" | "local") => {
    const { configObject, setListeners } = get();
    const testEnv = testingEnvironment || configObject.config.testingEnvironment || "auto";

    if (testEnv === "auto") {
      set({ compilerSocket: EventProxy.getEmitter(ENVIRONMENT) });
    } else if (testEnv === "cloud") {
      set({ compilerSocket: EventProxy.getEmitter("localStorage") });
    } else if (testEnv === "local") {
      set({ compilerSocket: EventProxy.getEmitter("localhost") });
    }
    set({ testingEnvironment: testEnv });

    return await setListeners();
  },
  setListeners: async () => {
    const {
      compilerSocket,
      toastFromStatus,
      setTestResult,
      setFeedbackButtonProps,
      setOpenedModals,
      setBuildButtonPrompt,
      registerTelemetryEvent,
      environment,
      useConsumable,
      getCurrentExercise
    } = get();

    const debounceTestingSuccess = debounce((data: any) => {
      get().clearCompilationWatchdog();
      set({ evaluationRescue: null });
      const stdout = removeSpecialCharacters(data.logs[0]);

      setTestResult("successful", stdout);
      set({ isCompiling: false, serviceError: false });
      set({ lastState: "success", terminalShouldShow: true });
      toastFromStatus("testing-success");
      eventBus.emit("assessment_completed", {
        status: "SUCCESS",
        ended_at: Date.now(),
        type: "code",
        score: 100,
      });

      if (isWebTelemetryEnvironment(environment)) {
        registerTelemetryEvent("test", data.result);
      }

      if (data.ai_required) {
        useConsumable("ai-compilation");
      }

      if (get().targetButtonForFeedback === "feedback") {
        setFeedbackButtonProps("test-and-send", "bg-success text-white");
      } else {
        setBuildButtonPrompt("see-terminal-output", "bg-success text-white");
      }
      playEffect("success");
      Notifier.confetti();

      if (isWebTelemetryEnvironment(environment)) {
        const currentExercise = getCurrentExercise();
        // A test that just ran is live in this session, never an orphan.
        TelemetryManager.setExerciseTesteable(currentExercise.slug, true);
        TelemetryManager.registerTesteableElement(Number(currentExercise.position), {
          hash: currentExercise.slug,
          searchString: currentExercise.slug,
          type: "test",
          is_completed: true,
        });
      }
    }, 100);

    const debounceTestingError = debounce((data: any) => {
      get().clearCompilationWatchdog();
      set({ evaluationRescue: null });
      const stdout = removeSpecialCharacters(data.logs[0]);
      set({ isCompiling: false, serviceError: false });
      setTestResult("failed", stdout);
      set({ lastState: "error", terminalShouldShow: true });
      toastFromStatus("testing-error");
      eventBus.emit("assessment_completed", {
        status: "ERROR",
        ended_at: Date.now(),
        type: "code",
        score: 0,
      });
      if (isWebTelemetryEnvironment(environment)) {
        registerTelemetryEvent("test", data.result);
      }
      if (data.ai_required) {
        useConsumable("ai-compilation");
      }

      if (get().targetButtonForFeedback === "feedback") {
        setFeedbackButtonProps("Try again", "bg-fail text-white");
      } else {
        setBuildButtonPrompt("Try again", "bg-fail text-white");
      }
      playEffect("error");

      if (isWebTelemetryEnvironment(environment)) {
        const currentExercise = getCurrentExercise();
        // A test that just ran is live in this session, never an orphan.
        TelemetryManager.setExerciseTesteable(currentExercise.slug, true);
        TelemetryManager.registerTesteableElement(
          Number(currentExercise.position),
          {
            hash: currentExercise.slug,
            searchString: currentExercise.slug,
            type: "test",
            is_completed: false,
          }
        );
      }
    }, 100);

    let compilerErrorHandler = debounce(async (data: any) => {
      data;
      get().clearCompilationWatchdog();
      set({ evaluationRescue: null });

      set({ lastState: "error", terminalShouldShow: true });
      set({ isCompiling: false, serviceError: false });

      setBuildButtonPrompt("try-again", "bg-fail text-white");

      toastFromStatus("compiler-error");
      if (isWebTelemetryEnvironment(environment)) {
        registerTelemetryEvent("compile", data);
      }
      if (data.ai_required) {
        useConsumable("ai-compilation");
      }
      // playEffect("error");
    }, 100);

    let compilerSuccessHandler = debounce(async (data: any) => {
      data;
      get().clearCompilationWatchdog();
      set({ evaluationRescue: null });
      set({ lastState: "success", terminalShouldShow: true });
      set({ isCompiling: false, serviceError: false });

      toastFromStatus("compiler-success");

      setBuildButtonPrompt("see-terminal-output", "bg-success text-white");
      if (isWebTelemetryEnvironment(environment)) {
        registerTelemetryEvent("compile", data);
      }
      if (data.ai_required) {
        useConsumable("ai-compilation");
      }
      // playEffect("success");
    }, 100);

    compilerSocket.on("telemetry_event", (data: any) => {
      registerTelemetryEvent(data.data.event, data.data.data);
    });

    compilerSocket.onStatus("testing-success", debounceTestingSuccess);
    compilerSocket.onStatus("testing-error", debounceTestingError);
    compilerSocket.onStatus("compiler-error", compilerErrorHandler);
    compilerSocket.onStatus("compiler-success", compilerSuccessHandler);

    compilerSocket.onStatus("service-error", () => {
      get().failCompilation();
    });

    compilerSocket.onStatus("retrying", (data: any) => {
      const text = "Retrying...";
      if (data?.targetButton === "feedback") {
        setFeedbackButtonProps(text, "palpitate");
      } else {
        setBuildButtonPrompt(text, "palpitate");
      }
    });

    compilerSocket.onStatus("open_window", () => {
      toastFromStatus("open_window");
    });
    compilerSocket.on("dialog", (data: any) => {
      set({ dialogData: data.data });
      setOpenedModals({ dialog: true });
    });

    return true;
  },

  figureEnvironment: async () => {
    const { setOpenedModals } = get();
    const env = await getEnvironment();
    console.log("Environment figured out!", env);
    FetchManager.init(env, HOST, () => {
      if (env !== "scorm") {
        setOpenedModals({ login: true });
      }
    });
    if (env === "localStorage") {
      set({ agent: "cloud" });
    }

    return { message: "Environment figured out!" };
  },
  handleEnvironmentChange: (event: any) => {
    console.log("New environment detected", event)
    set({ environment: event.detail.environment });
  },

  getCurrentExercise: () => {
    const { exercises, currentExercisePosition } = get();

    if (!exercises || exercises.length === 0) {
      return {};
    }
    // @ts-ignore
    return exercises[currentExercisePosition];
  },

  setExerciseMessages: (messages, position) => {
    set({
      exerciseMessages: { ...get().exerciseMessages, [position]: messages },
    });
  },

  setShowVideoTutorial: (show: boolean) => {
    set({ showVideoTutorial: show });
  },

  // functions
  setBuildButtonPrompt: (t, c = "") => {
    set({ buildbuttonText: { text: t, className: c } });
  },

  setFeedbackButtonProps: (t, c = "") => {
    set({ feedbackbuttonProps: { text: t, className: c } });
  },

  startCompilationWatchdog: () => {
    get().clearCompilationWatchdog();
    const id = setTimeout(async () => {
      if (!get().isCompiling) return;
      const rescue = get().evaluationRescue;
      if (rescue) {
        const rescued = await rescue();
        if (rescued) return;
      }
      if (get().isCompiling) get().failCompilation();
    }, RIGOBOT_EVALUATION_TIMEOUT_MS);
    set({ compilationWatchdog: id });
  },

  clearCompilationWatchdog: () => {
    const { compilationWatchdog } = get();
    if (compilationWatchdog) clearTimeout(compilationWatchdog);
    set({ compilationWatchdog: null });
  },

  setEvaluationRescue: (fn) => {
    set({ evaluationRescue: fn });
  },

  failCompilation: () => {
    const {
      setFeedbackButtonProps,
      setBuildButtonPrompt,
      language,
      targetButtonForFeedback,
      clearCompilationWatchdog,
    } = get();
    clearCompilationWatchdog();
    set({
      isCompiling: false,
      lastState: "error",
      serviceError: true,
      evaluationRescue: null,
    });
    if (targetButtonForFeedback === "feedback") {
      setFeedbackButtonProps("retry", "bg-fail text-white");
    } else {
      setBuildButtonPrompt("retry", "bg-fail text-white");
    }
    const [icon, message] = getStatus("service-error", language);
    toast.error(message, { icon, duration: 6000 });
  },

  setOpenedModals: (modals) => {
    const { openedModals } = get();

    if (modals.teacherOnboarding && !openedModals.teacherOnboarding) {
      set({ teacherOnboardingClosed: true });
    }

    // @ts-ignore
    set({ openedModals: { ...openedModals, ...modals } });
  },

  setToken: (newToken) => {
    set({ token: newToken });
  },
  setTerminalShouldShow: (shouldShow) => {
    set({ terminalShouldShow: shouldShow });
  },
  checkLoggedStatus: async (opts) => {
    const {
      startConversation,
      currentExercisePosition,
      setOpenedModals,
      checkParams,
      getUserConsumables,
      initRigoAI,
    } = get();

    const params = checkParams({ justReturn: true });

    try {
      let json = null;
      if (params.token) {
        set({ bc_token: params.token });
        json = await FetchManager.loginWithToken(params.token);
        set({ token: json.rigoToken });
        set({ user: json.user });
        setTimeout(() => {
          removeParam("token");
        }, 10000);
      } else {
        json = await FetchManager.checkLoggedStatus();

        set({ token: json.rigoToken });
        set({ bc_token: json.payload.token });
        set({ user: json.user });
      }

      if (opts && opts.startConversation) {
        startConversation(Number(currentExercisePosition));
      }

      getUserConsumables();
      initRigoAI();

      return true;
    } catch (err) {
      if (err instanceof MissingRigobotAccountError) {
        setOpenedModals({ login: false, rigobotInvite: true });
        return false;
      }
      console.log("ERROR WHILE TRYING TO CHECK LOGGED STATUS", err);

      set({ token: "" });
      setOpenedModals({ login: true });
      return false;
    }
  },
  getContextFilesContent: async () => {
    const { getCurrentExercise, currentContent, configObject, language } =
      get();
    let context = "";

    const getExtractor = (mode = "isolated") => {
      // Must return a boolean
      const modeToExtractor = {
        isolated: (file: TFile) => {
          return (
            !file.hidden &&
            !file.name.toLowerCase().includes("readme") &&
            !file.name.toLowerCase().includes("pycache")
          );
        },
        incremental: (file: TFile) => {
          return (
            (file && !file.name.toLowerCase().includes("readme")) ||
            !file.name.toLowerCase().includes("pycache")
          );
        },
      };
      // @ts-ignore
      return modeToExtractor[mode];
    };

    const currentExercise = getCurrentExercise();
    const slug = currentExercise.slug;
    let mode = configObject.config.grading;

    if (!["incremental", "isolated"].includes(mode)) mode = "incremental";

    const extractor = getExtractor(mode);

    const contextFiles = currentExercise.files.filter(extractor);
    // @ts-ignore
    const filePromises = contextFiles.map(async (file) => {
      const { fileContent } = await FetchManager.getFileContent(
        slug,
        file.name,
        {
          cached: true,
        }
      );

      return `
\`\`\`${file.name}
${fileContent}
\`\`\`
      `;
    });

    return Promise.all(filePromises).then((filesContext) => {
      context += filesContext.join("\n");
      context += `
### These are the given to the student for this exercise:
\`\`\`INSTRUCTIONS.md
${currentContent}
\`\`\`

### NOTES FOR AI: 
The user's set up the application in "${language}" language, give your feedback in "${language}" language, please.\`\`\`

      `;

      return context;
    });
  },

  fetchExercises: async () => {
    const { user_id, setOpenedModals, environment, token } = get();

    if (environment === "creatorWeb") {
      const slug = getSlugFromPath();
      if (!token || token === "") {
        setOpenedModals({ mustLogin: true });
        set({ mustLoginMessageKey: "to-access-this-course-you-need-to-login" });
        return;
      }
      const { isAuthor, status } = await isPackageAuthor(token, slug as string);

      if (!isAuthor) {
        if (status === 403) {
          setOpenedModals({ notAuthor: true });
        } else {
          setOpenedModals({ packageNotFound: true });
        }
        void ensureMinDuration(get().appLoadStartTime).then(() => set({ appReady: true }));
        return;
      }
    }

    try {
      const config = await FetchManager.getExercises(token);
      if (!config) {
        console.error("Config were not fetched from fetch manager");

        return
      };

      if (
        config.config.authentication &&
        config.config.authentication.mandatory
      ) {
        set({ authentication: { mandatory: true } });
      }

      if (config.config.assessment && config.config.assessment.maxQuizRetries) {
        set({ maxQuizRetries: config.config.assessment.maxQuizRetries });
      }

      if (
        config.config.warnings &&
        config.config.warnings.agent &&
        environment !== "localStorage"
      ) {
        set({
          dialogData: { message: config.config.warnings.agent, format: "md" },
        });
        setOpenedModals({ dialog: true });
      }

      if (config.config.warnings && config.config.warnings.extension) {
        set({
          dialogData: {
            message: config.config.warnings.extension,
            format: "md",
          },
        });
        setOpenedModals({ dialog: true });
      }

      const slug = config.config.slug;
      TagManager.dataLayer({
        dataLayer: {
          event: "start_exercise",
          slug: slug,
          user_id: user_id,
        },
      });

      if (config.exercises && config.exercises.length > 0) {
        // Try to merge with session if available to preserve 'done' status
        const { sessionKey } = get();
        let exercisesToSet = config.exercises;

        // If we have a session key, try to get session and merge exercises
        if (sessionKey && token) {
          try {
            const session = await getSession(token, slug);
            if (session?.config_json?.exercises && session.config_json.exercises.length > 0) {
              exercisesToSet = mergeExercisesWithSession(
                config.exercises,
                session.config_json.exercises
              );
            }
          } catch (error) {
            // If session fetch fails, continue with config exercises
            console.log("Could not fetch session for merge in fetchExercises:", error);
          }
        }

        set({ exercises: exercisesToSet });
      }

      if (config.currentExercise) {
        const foundExercise = config.exercises.findIndex(
          (exercise: TExercise) => exercise.slug === config.currentExercise
        );
        if (foundExercise !== -1) {
          set({ currentExercisePosition: foundExercise });
        }
      }

      const courseTitle = resolveCourseTitle(
        config.config.title,
        get().language
      );
      if (courseTitle) set({ lessonTitle: courseTitle });

      const prevSlug = (get().configObject?.config?.slug ?? "").trim();
      const newSlug = (config.config.slug ?? "").trim();
      if (prevSlug !== "" && prevSlug !== newSlug) {
        set({ packageId: null, packageIdSlug: null });
      }

      set({ configObject: config });

      if (
        config.config.editor &&
        config.config.editor.agent &&
        environment !== "localStorage"
      ) {
        set({ agent: config.config.editor.agent });
      }

      return true;
    } catch (err) {
      console.error("Error fetching exercises", describeError(err));
      disconnected();
      return false;
    }
  },
  fetchPackageMetadata: async () => {
    const { token, configObject, packageId, packageIdSlug } = get();
    const slug = (configObject?.config?.slug ?? "").trim();
    if (!token?.trim() || !slug) {
      return;
    }
    if (slug === packageIdSlug && packageId != null) {
      return;
    }
    const result = await fetchLearnpackPackageInfo(token, slug);
    if (!result.id) {
      return;
    }
    const idStr = result.id;
    set({ packageId: idStr, packageIdSlug: slug });
    TelemetryManager.mergePackageIdIfMissing(idStr);
  },
  checkParams: ({ justReturn }) => {
    const { setLanguage, setPosition, language, setOpenedModals } = get();

    let paramsObject = getParamsObject();

    if (justReturn) {
      return paramsObject;
    }

    const paramsActions: TParamsActions = {
      language: (value: string) => {
        // console.log("Language found in params");
        if (!(language === value)) {
          setLanguage(value, false);
        }
      },
      currentExercise: (value: string) => {
        setPosition(Number(value));
      },
      iframe: (value: string) => {
        if (value.toLowerCase() === "true") {
          set({ isIframe: true });
        }
        if (value.toLowerCase() === "false") {
          set({ isIframe: false });
        }
      },
      theme: (value: string) => {
        if (["light", "dark"].includes(value.toLowerCase().trim())) {
          set({ theme: value });
        }
      },
      autoclose: (value: string) => {
        if (value.toLowerCase() === "true") {
          // Close the tab
          setOpenedModals({ closeWindow: true });
        }
      },
      token: (value: string) => {
        set({ bc_token: value });
      },
    };

    const entries = Object.entries(paramsObject);

    for (let [key, value] of entries) {
      if (key in paramsActions) {
        paramsActions[key](value);
      } else {
        console.debug(`Unknown param passed: ${key}`);
      }
    }

    return paramsObject;
  },

  fetchSingleExerciseInfo: async (index) => {
    const { exercises, updateEditorTabs, initCompilerSocket, environment } = get();

    if (exercises.length <= 0) {
      return;
    }

    const slug = exercises[index]?.slug;

    if (!slug) {
      return;
    }

    const exercise = await FetchManager.getExerciseInfo(slug);

    let isTesteable = exercise.graded;
    let isBuildable;
    let hasSolution = false;

    if (exercise.entry) isBuildable = true;
    if (!exercise.language) isBuildable = false;

    // Special case, we have interactive files, but we don't have entry or language, 
    // it means the CLI is not capable of compiling, then:
    if (needsCloudCompiler(exercise)) {
      isBuildable = true;
      isTesteable = true;
      await initCompilerSocket("cloud");
    };
    // @ts-ignore
    const solutionFiles = exercise.files.filter((file) =>
      file.name.includes("solution.hide")
    );

    if (solutionFiles.length > 0) {
      hasSolution = true;
      let solution = await FetchManager.getFileContent(
        slug,
        solutionFiles[0].name
      );
      set({ currentSolution: solution.fileContent });
    }

    set({
      isTesteable: isTesteable,
      isBuildable: isBuildable,
      hasSolution: hasSolution,
    });

    if (isWebTelemetryEnvironment(environment)) {
      TelemetryManager.setExerciseTesteable(slug, Boolean(isTesteable));
    }

    if (isTesteable && isWebTelemetryEnvironment(environment) && !TelemetryManager.hasTesteableElementByHash(index, slug)) {
      TelemetryManager.registerTesteableElement(index, {
        hash: slug,
        searchString: slug,
        type: "test",
        is_completed: false,
      });
    }

    updateEditorTabs();
    return exercise;
  },

  setPosition: async (newPosition) => {
    // Flush any pending debounced bucket saves before switching exercise.
    flushPendingBucketSaves();

    const {
      startConversation,
      fetchReadme,
      token,
      setBuildButtonPrompt,
      setFeedbackButtonProps,
      checkParams,
      registerTelemetryEvent,
      telemetryReady,
      updateDBSession,
    } = get();

    let params = checkParams({ justReturn: true });
    setQueryParams({ ...params, currentExercise: String(newPosition) });

    set({ currentExercisePosition: newPosition });

    if (token) {
      startConversation(newPosition);
    }
    setBuildButtonPrompt("see-terminal-output", "");
    setFeedbackButtonProps("test-and-send", "");
    set({
      lastState: "",
      lastTestResult: {
        status: "",
        logs: "",
      }
    });

    // Only register open_step if telemetry is already initialized. When setPosition
    // is called during app init (e.g. from checkParams before startTelemetry runs),
    // TelemetryManager.current is null and the event would be queued as a retry.
    // That retry fires ~2s later with prevStep already set, incorrectly marking the
    // step as is_completed=true. startTelemetry() registers the initial open_step
    // itself once the manager is ready.
    if (telemetryReady) {
      registerTelemetryEvent("open_step", {
        step_position: newPosition,
      });
    }
    fetchReadme();
    setTimeout(updateDBSession, 5000);
  },
  startConversation: async (exercisePosition) => {
    const { token, learnpackPurposeId, conversationIdsCache } = get();

    let conversationId = null;
    let initialData = null;

    if (!token) {
      return;
    }

    try {
      conversationId = conversationIdsCache[exercisePosition];
      if (!conversationId) {
        throw new Error("ConversationID not found in cache");
      }
    } catch (err) {
      initialData = await startChat(learnpackPurposeId, token);
      conversationId = initialData.conversation_id;
    }

    if (initialData && initialData.salute) {
      set({ chatInitialMessage: initialData.salute });
    }

    set({
      conversationIdsCache: {
        ...conversationIdsCache,
        [exercisePosition]: conversationId,
      },
    });

    // chatSocket.emit("start", {
    //   token: token,
    //   purpose: learnpackPurposeId,
    //   conversationId: conversationId,
    // });
  },

  /**
   * creatorWeb: run after successful loginToRigo (token set). Mirrors start() from
   * fetchExercises through getSyncNotifications, except initRigoAI is NOT called here —
   * loginToRigo already calls initRigoAI() in its try block before this. In start(), initRigoAI
   * runs between startTelemetry and getSyllabus; omitting it here avoids a duplicate call.
   */
  bootstrapCreatorWebAfterAuth: async () => {
    const {
      fetchExercises,
      checkParams,
      fetchReadme,
      initCompilerSocket,
      startConversation,
      setOpenedModals,
      getOrCreateActiveSession,
      ensureTelemetryStarted,
      getSyllabus,
      getSyncNotifications,
    } = get();

    const fetchOk = await fetchExercises();
    if (fetchOk !== true) {
      setOpenedModals({ login: false, mustLogin: false });
      return;
    }

    const params = checkParams({ justReturn: false });
    if (!params.currentExercise) {
      await fetchReadme();
    }
    initCompilerSocket();
    RigoAI.load();
    startConversation(Number(get().currentExercisePosition));
    setOpenedModals({ login: false, mustLogin: false });
    await getOrCreateActiveSession();
    await ensureTelemetryStarted();
    await getSyllabus();
    await getSyncNotifications();
  },

  // @ts-ignore
  loginToRigo: async (loginInfo) => {
    const {
      setToken,
      startConversation,
      currentExercisePosition,
      setOpenedModals,
      language,
      reportEnrichDataLayer,
      getOrCreateActiveSession,
      ensureTelemetryStarted,
      getUserConsumables,
      initRigoAI,
      environment,
      bootstrapCreatorWebAfterAuth,
    } = get();

    try {
      const json = await FetchManager.login(loginInfo);

      set({
        bc_token: json.token,
        user_id: json.user_id,
        user: json.user,
      });

      if (json.rigobot == null) {
        throw new MissingRigobotAccountError(
          "No rigobot user found, did you already accept Rigobot's invitation?"
        );
      }
      setToken(json.rigobot.key);

      toast.success(loginInfo.messages.success, {
        icon: "✅",
      });
      reportEnrichDataLayer("session_load", {
        method: "native",
        user_id: json.user_id,
        language: language,
        path: window.location.href,
        agent: "cloud",
      });
      getUserConsumables();
      initRigoAI();
    } catch (error) {
      if (error instanceof MissingRigobotAccountError) {
        setOpenedModals({ login: false, rigobotInvite: true });
        return false;
      } else {
        toast.error(loginInfo.messages.error);
        return false;
      }
    }

    if (environment === "creatorWeb") {
      await bootstrapCreatorWebAfterAuth();
      return true;
    }

    startConversation(Number(currentExercisePosition));
    setOpenedModals({ login: false, mustLogin: false });
    await getOrCreateActiveSession();
    if (environment !== "localhost") {
      set({ appReady: false, appLoadingError: null, appLoadStartTime: Date.now() });
    }
    await ensureTelemetryStarted();
    return true;
  },

  checkRigobotInvitation: async (messages) => {
    try {
      const { bc_token, setToken, openLink, language, environment } = get();

      const acceptRigobot = () => {
        const inviteUrl =
          `${RIGOBOT_HOST}/invite?referer=4geeks&lang=` +
          correctLanguage(language) +
          "&token=" +
          bc_token +
          "&callback=" +
          convertUrlToBase64(window.location.href + "?autoclose=true");

        openLink(inviteUrl);
      };

      const rigoAcceptedUrl = `${RIGOBOT_HOST}/v1/auth/me/token?breathecode_token=${bc_token}`;
      const res = await fetch(rigoAcceptedUrl);

      if (res.status != 200) {
        toast.error(messages.error, {
          icon: svgs.rigoSvg,
        });
        acceptRigobot();
        return false;
      }
      const data = await res.json();
      console.log("DATA FROM RIGOBOT INVITATION", data);

      setToken(data.key);

      if (environment === "localhost") {
        const payload = { token: data.key };

        const config = {
          method: "post",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        };
        await fetch(`${HOST}/set-rigobot-token`, config);
      }

      const {
        token: rigoToken,
        configObject,
        environment: currentEnv,
        getOrCreateActiveSession,
        ensureTelemetryStarted,
      } = get();
      if (rigoToken && configObject) {
        await getOrCreateActiveSession();
        if (currentEnv !== "localhost") {
          set({ appReady: false, appLoadingError: null, appLoadStartTime: Date.now() });
        }
        await ensureTelemetryStarted();
      }

      return data.key;
    } catch (error) {
      console.log(error, "ERROR");
      return false;
    }
  },

  openLink: (url, opts = { redirect: false }) => {
    const { compilerSocket, getCurrentExercise } = get();
    const options = { ...opts };
    const data = {
      url,
      exerciseSlug: getCurrentExercise().slug,
      options,
    };
    compilerSocket.openWindow(data);
  },
  updateEditorTabs: (newTab = null) => {
    const { getCurrentExercise, editorTabs, environment, setFileLoadNotFound, mode } =
      get();

    const exercise = getCurrentExercise();


    // @ts-ignore
    const notHidden = exercise.files.filter((f) => !f.hidden);
    let editorTabsCopy = [...editorTabs];

    if (newTab) {
      // @ts-ignore
      const tabExists = editorTabsCopy.some((tab) => tab.name === newTab.name);

      if (tabExists) {
        const tabIndex = editorTabsCopy.findIndex(
          // @ts-ignore
          (t) => t.name === newTab.name
        );
        editorTabsCopy[tabIndex] = {
          // @ts-ignore
          ...newTab,
          // @ts-ignore
          isActive: newTab.name === "terminal" ? false : true,
        };
      } else {
        // @ts-ignore
        if (newTab.name === "terminal") {
          editorTabsCopy.push({
            // @ts-ignore
            ...newTab,
            isActive: false,
          });
        } else {
          editorTabsCopy = editorTabsCopy.map((tab) => ({
            ...tab,
            isActive: false,
          }));

          editorTabsCopy.push({
            // @ts-ignore
            ...newTab,
            isActive: true,
          });
        }
      }
    }

    const updateTabs = async () => {
      for (const [index, element] of notHidden.entries()) {
        let content = "";

        const result = await FetchManager.getFileContent(
          exercise.slug,
          element.name,
          { cached: true }
        );
        const { fileContent, edited, notFound } = result;

        if (environment === "creatorWeb") {
          setFileLoadNotFound(exercise.slug, element.name, !!notFound);
        }
        content = notFound ? "" : fileContent;

        // Only persist to bucket in creator mode; avoid writing in student mode.
        if (mode === "creator" && !notFound && "content" in element && element.content !== content) {
          await FetchManager.saveFileContent(
            exercise.slug,
            element.name,
            content
          );
        }

        const tabExists = editorTabsCopy.some(
          (tab) => tab.name === element.name
        );

        const tab = {
          id: index,
          content: content,
          name: element.name,
          isActive: index === 0 && !newTab,
          modified: edited,
        };

        if (!tabExists) {
          editorTabsCopy = [...editorTabsCopy, tab];
        } else {
          const tabIndex = editorTabsCopy.findIndex(
            (t) => t.name === element.name
          );
          editorTabsCopy[tabIndex] = tab;
        }
      }
      const someActive = editorTabsCopy.some((tab) => tab.isActive);
      if (!someActive && editorTabsCopy.length > 0) {
        editorTabsCopy[0].isActive = true;
      }
      set({ editorTabs: [...editorTabsCopy] });

      if (
        editorTabsCopy.length > 0 &&
        isWebTelemetryEnvironment(environment)
      ) {
        set({ isTesteable: true, isBuildable: true });
      }
    };
    updateTabs();
  },

  cleanTerminal: () => {
    const { editorTabs } = get();
    const newTabs = editorTabs.filter((t) => t.name !== "terminal");
    set({ editorTabs: [...newTabs] });
  },

  setFileLoadNotFound: (lessonSlug: string, filename: string, notFound: boolean) => {
    const { fileLoadNotFoundByLesson } = get();
    const list = fileLoadNotFoundByLesson[lessonSlug] ?? [];
    const next = notFound
      ? list.includes(filename) ? list : [...list, filename]
      : list.filter((f) => f !== filename);
    set({
      fileLoadNotFoundByLesson: {
        ...fileLoadNotFoundByLesson,
        [lessonSlug]: next,
      },
    });
  },

  clearFileLoadNotFoundForLesson: (lessonSlug: string) => {
    const { fileLoadNotFoundByLesson } = get();
    const next = { ...fileLoadNotFoundByLesson };
    delete next[lessonSlug];
    set({ fileLoadNotFoundByLesson: next });
  },

  setLessonSyncInProgress: (slug: string | null) => {
    set({ lessonSyncInProgress: slug });
  },

  syncLessonFilesFromEditor: async (lessonSlug: string) => {
    const { setLessonSyncInProgress, clearFileLoadNotFoundForLesson, fetchExercises, updateEditorTabs } = get();
    setLessonSyncInProgress(lessonSlug);
    try {
      await synchronizeLessonFiles(lessonSlug);
      clearFileLoadNotFoundForLesson(lessonSlug);
      await fetchExercises();
      updateEditorTabs();
      toast.success(i18n.t("sync-lesson-files-success"));
    } catch {
      toast.error(i18n.t("sync-lesson-files-error"));
    } finally {
      setLessonSyncInProgress(null);
    }
  },

  fetchReadme: async () => {
    const {
      language,
      exercises,
      currentExercisePosition,
      fetchSingleExerciseInfo,
      configObject,
      isBuildable, // Already available in store
    } = get();

    // @ts-ignore
    const slug = exercises[currentExercisePosition]?.slug;
    if (!slug) {
      return;
    }

    const exercise = await FetchManager.getReadme(slug, language);

    if (!exercise) return;

    if (exercise.error) {
      set({
        currentContent:
          "Sorry, we couldn't find the exercise. Please contact support.",
      });
      return;
    }

    if (exercise.attributes && exercise.attributes.tutorial) {
      // learners land on the lesson with its video view open (it waits for play); creators keep the button
      set({ videoTutorial: exercise.attributes.tutorial, showVideoTutorial: get().mode !== "creator" });
    } else if (exercise.attributes.intro) {
      // openLink(exercise.attributes.intro);
      // learners: the lesson's video view opens, waiting for play; creators: the floating window, as before
      set({
        videoTutorial: exercise.attributes.intro,
        showVideoTutorial: true,
      });
    } else {
      set({ videoTutorial: "", showVideoTutorial: false });
    }

    let readme = fillReadmePlaceholders(
      exercise.body,
      HOST,
      // @ts-ignore
      configObject.config.variables
    );

    // Clean code_challenge_proposals if code files exist
    // This handles both new and legacy lessons
    if (hasCodeFiles(isBuildable)) {
      const { cleaned, hadProposals } = cleanCodeChallengeProposals(readme);

      if (hadProposals) {
        console.log(
          "🧹 Code files detected, cleaning code_challenge_proposals (except GENERATING)"
        );
        readme = cleaned;

        // Remove from backend in background (non-blocking)
        const courseSlug = configObject?.config?.slug;
        if (courseSlug) {
          removeCodeChallengeProposalsFromBackend(slug, courseSlug).catch(
            (err) => console.error("Failed to cleanup proposals:", err)
          );
        }
      }
    }

    // console.log(exercise, "exercise from api");

    set({ currentContent: readme });
    set({ editorTabs: [] });
    // @ts-ignore
    fetchSingleExerciseInfo(currentExercisePosition);
    // updateEditorTabs();
    
    // Update history status when loading README
    await get().updateHistoryStatus();
    
    return true;
  },

  toggleSidebar: () => {
    changeSidebarVisibility();
  },

  setLanguage: (language, fetchExercise = true) => {
    const { fetchReadme, checkParams, configObject } = get();
    const courseTitle = resolveCourseTitle(configObject?.config?.title, language);

    set({
      language,
      ...(courseTitle ? { lessonTitle: courseTitle } : {}),
    });
    syncUiLanguage(language);

    let params = checkParams({ justReturn: true });
    setQueryParams({ ...params, language: language });

    if (fetchExercise) {
      fetchReadme();
    }
  },

  updateCourseTitle: (language, title) => {
    const { configObject } = get();
    const nextTitle = {
      ...(configObject?.config?.title || {}),
      [language]: title,
    };
    const nextConfig = {
      ...configObject,
      config: {
        ...configObject.config,
        title: nextTitle,
      },
    };
    set({ configObject: nextConfig });
    const courseTitle = resolveCourseTitle(nextTitle, get().language);
    if (courseTitle) set({ lessonTitle: courseTitle });
  },

  getSyllabus: async () => {
    const { environment } = get();

    if (environment !== "creatorWeb") {
      return [];
    }

    const syllabus = await FetchManager.getSyllabus();
    if (!syllabus || syllabus.length === 0) {
      return [];
    }
    set({ syllabus });

    // Recover pending translations from syllabus, but ONLY if files don't exist yet
    if (syllabus?.lessons) {
      const { exercises } = get();
      const pendingTranslations: TLanguageTranslation[] = [];

      // Collect all languages that were started according to syllabus
      const languagesInProgress = new Set<string>();

      syllabus.lessons.forEach((lesson: any) => {
        if (lesson.translations) {
          Object.entries(lesson.translations).forEach(([lang, trans]: [string, any]) => {
            // If translation was started (has startedAt), track it
            if (trans.startedAt && !trans.completedAt) {
              languagesInProgress.add(lang);
            }
          });
        }
      });


      // For each language that was started, check if files actually exist
      // Strategy: Files are the source of truth (primary), completedAt is backup (secondary)
      // This ensures resilience: if syllabus update fails but file exists, we still detect completion
      // The ex.translations object comes from backend and is based on actual README files,
      // so checking ex.translations[lang] is equivalent to checking file existence

      let langCompletionRate: Record<string, { pendingCount: number, totalCount: number }> = {}

      languagesInProgress.forEach(lang => {
        langCompletionRate[lang] = { pendingCount: 0, totalCount: syllabus.lessons.length }
        const allHaveTranslation = exercises.every((ex: TExercise) => {
          // PRIORITY 1: Check if translation file exists (source of truth)
          // The translations object comes from backend endpoint that detects README files
          const hasFile = ex.translations && ex.translations[lang];

          // Special case for English: README.md (without language code) is the English translation
          if (lang === "en" && !hasFile) {
            // Fallback: check if README.md exists in files array
            const hasReadmeMd = ex.files && ex.files.some((f: TFile) =>
              f.name === "README.md" || f.name.endsWith("/README.md")
            );
            if (hasReadmeMd) { return true }
            else { langCompletionRate[lang].pendingCount++; }
          }

          langCompletionRate[lang].pendingCount++;

          // File existence is the source of truth
          // If file doesn't exist, translation is not complete (even if completedAt exists in syllabus)
          // This ensures consistency: if file was deleted or upload failed, we detect it correctly
          return hasFile;
        });

        if (!allHaveTranslation) {
          // Files don't exist yet, so it's truly pending
          const firstTransWithLang = syllabus.lessons.find((l: any) =>
            l.translations && l.translations[lang]
          );

          pendingTranslations.push({
            code: lang,
            status: "translating",
            startedAt: firstTransWithLang?.translations[lang]?.startedAt || Date.now(),
            completedExercises: langCompletionRate[lang].pendingCount,
            totalExercises: langCompletionRate[lang].totalCount,
          });
        } else {
          console.log(`Translation for ${lang} is complete (all files exist), not adding to pending`);
        }
      });

      if (pendingTranslations.length > 0) {
        set({ pendingTranslations });
      }
    }

    return syllabus;
  },

  getSyncNotifications: async () => {
    const { environment, exercises } = get();

    if (environment !== "creatorWeb") {
      return;
    }

    try {
      const data = await fetchSyncNotifications();

      if (!data || !data.notifications) {
        set({ syncNotifications: [] });
        return;
      }

      // Transform backend data to frontend format
      const notifications: TSyncNotification[] = data.notifications.map((notif: any) => {
        const exercise = exercises.find(ex => ex.slug === notif.lessonSlug);
        const availableLanguages = Object.keys(exercise?.translations || {});
        const targetLanguages = availableLanguages.filter(
          lang => lang !== notif.sourceLanguage
        );

        return {
          id: notif.id,
          lessonSlug: notif.lessonSlug,
          lessonTitle: notif.lessonTitle,
          sourceLanguage: notif.sourceLanguage,
          targetLanguages,
          createdAt: notif.createdAt,
          updatedAt: notif.updatedAt,
          status: notif.status,
          syncProgress: notif.syncProgress,
          error: notif.error,
        };
      });

      set({ syncNotifications: notifications });
    } catch (error) {
      console.error("Error fetching sync notifications:", error);
      // Set empty array on error to avoid stale state
      set({ syncNotifications: [] });
    }
  },

  dismissSyncNotification: async (notificationId: string, lessonSlug: string) => {
    try {
      await dismissSyncNotificationAPI(notificationId, lessonSlug);

      // Update local state
      const { syncNotifications } = get();
      set({
        syncNotifications: syncNotifications.filter(n => n.id !== notificationId),
      });

      toast.success(i18n.t("sync-dismissed"));
    } catch (error) {
      console.error("Error dismissing syncronization:", error);
      toast.error(i18n.t("error-dismissing-sync"));
    }
  },

  acceptSyncNotification: async (notification: TSyncNotification) => {
    const { token, userConsumables } = get();

    if (!token) {
      toast.error(i18n.t("authentication-required"));
      return;
    }

    const needsConsumable = userConsumables.ai_generation !== -1;

    if (needsConsumable && userConsumables.ai_generation < 1) {
      toast.error(i18n.t("sync-consumable-insufficient"));
      return;
    }

    // Mark as processing locally so the card reacts right away
    const { syncNotifications } = get();
    set({
      syncNotifications: syncNotifications.map(n =>
        n.id === notification.id
          ? { ...n, status: "processing" as TSyncNotificationStatus }
          : n
      ),
    });

    try {
      await acceptSyncNotificationAPI(
        notification.id,
        notification.lessonSlug,
        token
      );
    } catch (error) {
      console.error("Error accepting sync notification:", error);

      const alreadyProcessing =
        error instanceof SyncNotificationError && error.status === 409;

      toast.error(
        i18n.t(
          alreadyProcessing ? "sync-already-processing" : "error-starting-sync"
        )
      );

      // Read the real state back from the server instead of guessing it:
      // forcing "pending" here is what made a notification look retryable
      // while the server had it in another state.
      await get().getSyncNotifications();
      return;
    }

    // The consumable is only spent once the server accepted the sync, so a
    // rejected retry no longer costs an AI generation.
    if (needsConsumable) {
      const consumed = await get().useConsumable("ai-generation");

      if (!consumed) {
        console.warn(
          "Synchronization started but the consumable could not be spent"
        );
      }
    }

    toast.success(i18n.t("sync-started"));
  },

  handlePositionChange: async (desiredPosition) => {
    const {
      configObject,
      currentExercisePosition,
      exercises,
      setPosition,
      isTesteable,
      runExerciseTests,
    } = get();

    if (!configObject || !configObject.config) {
      console.log("Impossible to continue, the configuration is not ready!");
      return;
    }

    if (isNaN(desiredPosition)) {
      desiredPosition = 0;
    }

    const gradingMode = configObject.config.grading;
    const lastExercise = exercises.length - 1;

    if (desiredPosition > lastExercise || desiredPosition < 0) {
      toast.error("The exercise you are looking for does not exist!");
      return;
    }

    if (desiredPosition == currentExercisePosition) {
      return;
    }

    let letPass = true;

    if (desiredPosition > Number(currentExercisePosition)) {
      letPass =
        !isTesteable ||
        gradingMode === "isolated" ||
        (gradingMode === "incremental" &&
          // @ts-ignore
          exercises[currentExercisePosition].done);
    }

    if (!letPass) {
      runExerciseTests({
        toast: true,
        setFeedbackButton: true,
        feedbackButtonText: "Running...",
        targetButton: "feedback",
      });
      return;
    }
    setPosition(Number(desiredPosition));
  },

  toastFromStatus: (status) => {
    const { language } = get();
    const [icon, message] = getStatus(status, language);
    let duration = 1500;
    if (status === "testing-error") {
      duration = 3000;
    }
    toast.success(message, { icon: icon, duration: duration });
  },

  setTestResult: (status, logs) => {
    logs;
    const {
      exercises,
      currentExercisePosition,
      editorTabs,
      environment,
      mode,
      updateDBSession,
    } = get();
    const copy = [...exercises];
    const pos = Number(currentExercisePosition);

    copy[pos].done = status === "successful";

    const isWebStudent = isWebStudentEnvironment(environment, mode);

    if (status === "successful" && isWebStudent) {
      const MAX_FILE_SIZE = 50 * 1024;
      const MAX_TOTAL_SIZE = 200 * 1024;
      let totalSize = 0;
      const approvedFiles: TApprovedSolutionFile[] = [];

      for (const tab of editorTabs) {
        if (tab.name === "terminal") continue;
        if (tab.name.includes("solution.hide")) continue;

        const size = new Blob([tab.content || ""]).size;
        if (size > MAX_FILE_SIZE) continue;
        if (totalSize + size > MAX_TOTAL_SIZE) break;

        approvedFiles.push({ name: tab.name, content: tab.content || "" });
        totalSize += size;
      }

      copy[pos].approved_solution_files = approvedFiles;
    } else if (status === "failed") {
      copy[pos].approved_solution_files = undefined;
    }

    set({
      exercises: copy,
      lastTestResult: {
        status: status,
        logs: logs,
      },
    });

    updateDBSession();
  },

  setShouldBeTested: (value) => {
    set({ shouldBeTested: value });
  },
  build: async (buildText, submittedInputs = []) => {
    const {
      bc_token,
      token: rigoToken,
      environment,
      mode,
      setOpenedModals,
    } = get();

    if (!Boolean(bc_token) || !Boolean(rigoToken)) {
      setOpenedModals({ mustLogin: true });
      return;
    }

    // The balance is cached at login and may be stale (e.g. free-plan consumables
    // created a few seconds later): only when it says 0, ask breathecode again.
    if (
      isWebStudentEnvironment(environment, mode) &&
      !hasAiCompilations(get().userConsumables)
    ) {
      const hasCompilations = await get().ensureAiCompilations();
      if (hasCompilations === null) return;
      if (!hasCompilations) {
        setOpenedModals({ limitReached: true });
        get().reportEnrichDataLayer("learnpack_consumable_depleted ", {
          service_slug: "ai_compilation",
        });
        return;
      }
    }

    // Read the rest after the check: it may have awaited a request.
    const {
      setBuildButtonPrompt,
      compilerSocket,
      getCurrentExercise,
      editorTabs,
      token,
      updateEditorTabs,
      setEditorTabs,
      toastFromStatus,
      reportEnrichDataLayer,
    } = get();

    if (editorTabs.find((tab) => tab.name === "terminal")) {
      // change the  content of the terminal tab to a empty string
      setEditorTabs(
        editorTabs.map((tab) =>
          tab.name === "terminal" ? { ...tab, content: "" } : tab
        )
      );
    }

    setBuildButtonPrompt(buildText, "");
    toastFromStatus("compiling");
    set({ targetButtonForFeedback: "build" });

    const data = {
      exerciseSlug: getCurrentExercise().slug,
      token,
      updateEditorTabs,
      editorTabs,
      submittedInputs,
    };

    compilerSocket.emit("build", data);
    set({ lastStartedAt: new Date() });
    reportEnrichDataLayer("learnpack_run", {});
    set({ isCompiling: true });
    get().startCompilationWatchdog();
  },
  setEditorTabs: (tabs) => {
    set({ editorTabs: tabs });
  },
  runExerciseTests: async (opts, submittedInputs = []) => {
    const {
      bc_token,
      token: rigoToken,
      environment,
      mode,
      setOpenedModals,
    } = get();

    if (!Boolean(rigoToken) || !Boolean(bc_token)) {
      setOpenedModals({ mustLogin: true });
      return;
    }

    // Same check as build: re-fetch the cached balance only when it says 0.
    if (
      isWebStudentEnvironment(environment, mode) &&
      !hasAiCompilations(get().userConsumables)
    ) {
      const hasCompilations = await get().ensureAiCompilations();
      if (hasCompilations === null) return;
      if (!hasCompilations) {
        setOpenedModals({ limitReached: true });
        return;
      }
    }

    // Read the rest after the check: it may have awaited a request.
    const {
      compilerSocket,
      getCurrentExercise,
      setFeedbackButtonProps,
      toastFromStatus,
      token,
      updateEditorTabs,
      editorTabs,
      language,
      setEditorTabs,
      currentContent,
    } = get();

    if (editorTabs.find((tab) => tab.name === "terminal")) {
      // change the  content of the terminal tab to a empty string
      setEditorTabs(
        editorTabs.map((tab) =>
          tab.name === "terminal" ? { ...tab, content: "" } : tab
        )
      );
    }

    const data = {
      exerciseSlug: getCurrentExercise().slug,
      token,
      updateEditorTabs,
      editorTabs,
      submittedInputs,
      language,
      instructions: currentContent,
    };
    compilerSocket.emit("test", data);

    set({ shouldBeTested: false });
    if (opts?.targetButton) {
      set({ targetButtonForFeedback: opts.targetButton });
    }

    if (
      opts &&
      opts.setFeedbackButton &&
      opts.targetButton === "feedback" &&
      opts.feedbackButtonText
    ) {
      setFeedbackButtonProps(opts.feedbackButtonText, "palpitate");
    }

    if (opts && opts.toast) toastFromStatus("testing");
    set({ isCompiling: true });
    get().startCompilationWatchdog();
  },

  getOrCreateActiveSession: async () => {
    const {
      token,
      configObject,
      setOpenedModals,
      updateEditorTabs,
      tabHash,
      checkParams,
      handlePositionChange,
    } = get();
    let storedTabHash = tabHash;
    let params = checkParams({ justReturn: true });
    console.log("Config getting active session", configObject);

    if (params.autoclose) {
      return;
    }

    if (!token) return;

    if (!storedTabHash) {
      storedTabHash = await FetchManager.getTabHash();
      set({ tabHash: storedTabHash });
    }

    const fallbackSlug = getSlugFromPath();

    try {
      const session = await getSession(token, configObject.config.slug || fallbackSlug || "");


      if (!session.tab_hash) {
        // Ensure exercises have 'done' property before saving
        const exercisesWithDone = (configObject.exercises || []).map((ex: TExercise) => ({
          ...ex,
          done: ex.done ?? false
        }));

        const configToSave = {
          ...configObject,
          exercises: exercisesWithDone
        };

        await updateSession(
          token,
          storedTabHash,
          configObject.config.slug,
          configToSave,
          session.key
        );
        set({ sessionKey: session.key });
      }

      if (session.tab_hash && session.tab_hash !== storedTabHash) {
        setOpenedModals({ session: true });
        return;
      } else if (session.tab_hash && session.tab_hash === storedTabHash) {
        const freshConfig = get().configObject;
        set({
          configObject: {
            ...session.config_json,
            config: freshConfig.config,
          },
        });
        set({ sessionKey: session.key });

        if (
          session.config_json.exercises &&
          session.config_json.exercises.length > 0
        ) {
          // Merge exercises: preserve current metadata but restore 'done' status from session
          const currentExercises = get().exercises;
          const mergedExercises = mergeExercisesWithSession(
            currentExercises,
            session.config_json.exercises
          );
          set({ exercises: mergedExercises });

          if (session.config_json.currentExercise) {
            const exIndex = session.config_json.exercises.findIndex(
              (e: TExercise) => e.slug === session.config_json.currentExercise
            );
            handlePositionChange(exIndex);
          }
        }

        await FetchManager.setSessionKey(session.key);
        updateEditorTabs();
      } else {
        set({ sessionKey: session.key });
        return;
      }
    } catch (e) {
      console.error("Error trying to get session", describeError(e));
    }
  },
  updateDBSession: async () => {
    const {
      configObject,
      exercises,
      token,
      tabHash,
      sessionKey,
      // currentExercisePosition,
      getCurrentExercise,
    } = get();

    const exercise = getCurrentExercise();

    // Ensure all exercises have 'done' property initialized before saving
    const exercisesWithDone = exercises.map(ex => ({
      ...ex,
      done: ex.done ?? false
    }));

    const configCopy = {
      ...configObject,
      exercises: exercisesWithDone,
      currentExercise: exercise.slug,
    };

    let cachedSessionKey = "";
    if (!sessionKey) {
      cachedSessionKey = await FetchManager.getSessionKey();
    }

    await updateSession(
      token,
      tabHash,
      configObject.config.slug,
      configCopy,
      sessionKey || cachedSessionKey
    );
    console.log("Session updated successfully", configCopy);
  },
  updateFileContent: async (exerciseSlug, tab, updateTabs = false) => {
    const { exercises, updateEditorTabs, setShouldBeTested } = get();

    const newExercises = exercises.map((e) => {
      if (e.slug === exerciseSlug) {
        return {
          ...e,
          files: e.files.map((f: any) => {
            return f.name === tab.name
              ? {
                ...f,
                content: tab.content,
                modified: true,
              }
              : f;
          }),
        };
      } else {
        return e;
      }
    });

    // State updates: immediate (UI stays responsive).
    set({ exercises: newExercises });
    setShouldBeTested(true);
    if (updateTabs) {
      updateEditorTabs();
    }

    // Network PUT: debounced so we avoid 429; last content wins.
    debouncedSaveFileContent(exerciseSlug, tab.name, tab.content);
  },
  createNewFile: async (filename: string, content: string = "") => {
    const { getCurrentExercise, editorTabs, setEditorTabs, fetchExercises, mode } = get();
    const exercise = getCurrentExercise();

    try {
      if (mode === "creator") {
        const { createFile } = await import("../utils/creator");
        await createFile(exercise.slug, filename, content);
      } else {
        await FetchManager.createFile(exercise.slug, filename, content);
      }

      const newTab = {
        id: Math.max(...editorTabs.map(t => t.id), 0) + 1,
        content: content,
        name: filename,
        isActive: true,
        modified: false,
      };

      const updatedTabs = editorTabs.map(tab => ({ ...tab, isActive: false }));
      setEditorTabs([...updatedTabs, newTab]);

      await fetchExercises();

      console.log(`✅ File ${filename} created successfully`);
    } catch (error) {
      console.error("Error creating file:", error);
      throw error;
    }
  },
  renameFileInExercise: async (exerciseSlug: string, oldFilename: string, newFilename: string) => {
    const {
      exercises,
      editorTabs,
      setEditorTabs,
      fetchExercises,
      mode
    } = get();

    // Función auxiliar para calcular el nombre del archivo de solución
    const getSolutionFileName = (filename: string): string => {
      const lastDotIndex = filename.lastIndexOf(".");
      if (lastDotIndex > 0 && lastDotIndex < filename.length - 1) {
        // Archivo con extensión: nombreBase.extension -> nombreBase.solution.hide.extension
        const extension = filename.slice(lastDotIndex);
        const baseName = filename.slice(0, lastDotIndex);
        return `${baseName}.solution.hide${extension}`;
      } else {
        // Archivo sin extensión: nombre -> nombre.solution.hide
        return `${filename}.solution.hide`;
      }
    };

    const oldSolutionFileName = getSolutionFileName(oldFilename);
    const newSolutionFileName = getSolutionFileName(newFilename);

    try {
      if (mode === "creator") {
        const { renameFile } = await import("../utils/creator");
        await renameFile(exerciseSlug, oldFilename, newFilename);
      }

      // Actualizar editorTabs con el nuevo nombre (archivo principal y solución si existe)
      const updatedTabs = editorTabs.map((tab) => {
        if (tab.name === oldFilename) {
          return {
            ...tab,
            name: newFilename,
          };
        }
        // También actualizar el archivo de solución si existe
        if (tab.name === oldSolutionFileName) {
          return {
            ...tab,
            name: newSolutionFileName,
          };
        }
        return tab;
      });
      setEditorTabs(updatedTabs);

      // Actualizar exercises array (archivo principal y solución si existe)
      const updatedExercises = exercises.map((e) => {
        if (e.slug === exerciseSlug) {
          return {
            ...e,
            files: e.files.map((f: any) => {
              if (f.name === oldFilename) {
                return {
                  ...f,
                  name: newFilename,
                };
              }
              // También actualizar el archivo de solución si existe
              if (f.name === oldSolutionFileName) {
                return {
                  ...f,
                  name: newSolutionFileName,
                };
              }
              return f;
            }),
          };
        }
        return e;
      });
      set({ exercises: updatedExercises });

      // Actualizar LocalStorage si existe contenido en cache (archivo principal y solución)
      const cachedTabs = LocalStorage.getEditorTabs(exerciseSlug);
      if (cachedTabs && cachedTabs.length > 0) {
        const updatedCachedTabs = cachedTabs.map((tab: any) => {
          if (tab.name === oldFilename) {
            return {
              ...tab,
              name: newFilename,
            };
          }
          // También actualizar el archivo de solución si existe
          if (tab.name === oldSolutionFileName) {
            return {
              ...tab,
              name: newSolutionFileName,
            };
          }
          return tab;
        });
        LocalStorage.setEditorTabs(exerciseSlug, updatedCachedTabs);
      }

      // Refrescar ejercicios para sincronizar con el backend
      await fetchExercises();

      console.log(`✅ File ${oldFilename} renamed to ${newFilename} successfully`);
      // El backend también renombró el archivo de solución si existía
    } catch (error) {
      console.error("Error renaming file:", error);
      throw error;
    }
  },
  resetExercise: async ({ exerciseSlug }) => {
    const {
      updateEditorTabs,
      exercises,
      compilerSocket,
      updateDBSession,
      setEditorTabs,
      editorTabs,
      reportEnrichDataLayer,
      configObject,
      environment,
      mode,
    } = get();

    if (editorTabs.find((tab) => tab.name === "terminal")) {
      setEditorTabs(editorTabs.filter((tab) => tab.name !== "terminal"));
    }

    const newExercises = exercises.map((e) => {
      if (e.slug === exerciseSlug) {
        return {
          ...e,
          done: false,
          approved_solution_files: undefined,
          files: e.files.map((f: any) => {
            delete f.content;
            delete f.modified;
            return f;
          }),
        };
      } else {
        return e;
      }
    });

    const updatedConfigExercises = (configObject.exercises || []).map(
      (ex: TExercise) => {
        const fresh = newExercises.find((e) => e.slug === ex.slug);
        return fresh ?? ex;
      }
    );

    set({
      exercises: newExercises,
      lastState: "",
      configObject: { ...configObject, exercises: updatedConfigExercises },
    });

    try {
      await updateDBSession();
    } catch (e) {
      console.error("updateDBSession failed after resetExercise", e);
    }

    const data = {
      exerciseSlug: exerciseSlug,
      updateEditorTabs: updateEditorTabs,
    };
    compilerSocket.emit("reset", data);
    reportEnrichDataLayer("learnpack_reset", {});

    const isWebStudent = isWebStudentEnvironment(environment, mode);
    if (isWebStudent) {
      const exercise = newExercises.find((e) => e.slug === exerciseSlug);
      if (exercise) {
        TelemetryManager.registerTesteableElement(Number(exercise.position), {
          hash: exercise.slug,
          searchString: exercise.slug,
          type: "test",
          is_completed: false,
        });
      }
    }
  },
  unlockExerciseEditing: () => {
    const {
      exercises,
      currentExercisePosition,
      editorTabs,
      updateDBSession,
      environment,
      mode,
    } = get();
    const pos = Number(currentExercisePosition);
    const exercise = exercises[pos];

    const withoutTerminal = editorTabs.filter((t) => t.name !== "terminal");
    LocalStorage.setEditorTabs(exercise.slug, withoutTerminal);

    const copy = [...exercises];
    copy[pos] = {
      ...copy[pos],
      done: false,
      approved_solution_files: undefined,
    };

    set({ exercises: copy });
    updateDBSession();

    const isWebStudent = isWebStudentEnvironment(environment, mode);
    if (isWebStudent) {
      TelemetryManager.registerTesteableElement(Number(exercise.position), {
        hash: exercise.slug,
        searchString: exercise.slug,
        type: "test",
        is_completed: false,
      });
    }
  },
  sessionActions: async ({ action = "new" }) => {
    const {
      configObject,
      token,
      updateEditorTabs,
      tabHash,
      handlePositionChange,
    } = get();
    let storedTabHash = tabHash;
    if (!storedTabHash) {
      storedTabHash = await FetchManager.getTabHash();
    }
    if (action === "new") {
      // Ensure exercises have 'done' property before creating session
      const exercisesWithDone = (configObject.exercises || []).map((ex: TExercise) => ({
        ...ex,
        done: ex.done ?? false
      }));

      const configToSave = {
        ...configObject,
        exercises: exercisesWithDone
      };

      const session = await createSession(
        token,
        tabHash,
        configObject.config.slug,
        configToSave
      );
      await FetchManager.setSessionKey(session.key);
      set({
        sessionKey: session.key,
      });
    }

    if (action === "continue") {
      const session = await getSession(token, configObject.config.slug);
      await updateSession(
        token,
        tabHash,
        configObject.config.slug,
        null,
        session.key
      );

      set({
        configObject: session.config_json,
        sessionKey: session.key,
      });
      if (
        session.config_json.exercises &&
        session.config_json.exercises.length > 0
      ) {
        // Merge exercises: preserve current metadata but restore 'done' status from session
        const currentExercises = get().exercises;
        const mergedExercises = mergeExercisesWithSession(
          currentExercises,
          session.config_json.exercises
        );
        set({ exercises: mergedExercises });

        if (session.config_json.currentExercise) {
          const exIndex = session.config_json.exercises.findIndex(
            (e: TExercise) => e.slug === session.config_json.currentExercise
          );
          handlePositionChange(exIndex);
        }
      }
      await FetchManager.setSessionKey(session.key);
      updateEditorTabs();
    }
  },

  refreshDataFromAnotherTab: async ({ newToken, newTabHash, newBCToken }) => {
    const {
      token,
      bc_token,
      tabHash,
      getOrCreateActiveSession,
      initRigoAI,
      ensureTelemetryStarted,
    } = get();

    if (!(token === newToken)) {
      set({ token: newToken });
    }
    if (!(bc_token === newBCToken)) {
      set({ bc_token: newBCToken });
    }
    if (!(tabHash === newTabHash)) {
      set({ tabHash: newTabHash });
    }
    await getOrCreateActiveSession();
    initRigoAI();
    await ensureTelemetryStarted();
  },
  toggleTheme: () => {
    const { theme, checkParams } = get();
    let params = checkParams({ justReturn: true });
    if (theme === "dark") {
      setQueryParams({ ...params, theme: "light" });
      set({ theme: "light" });
    } else {
      setQueryParams({ ...params, theme: "dark" });
      set({ theme: "dark" });
    }
  },
  toggleRigo: (opts) => {
    const {
      token,
      isRigoOpened,
      setOpenedModals,
      showSidebar,
      setShowSidebar,
    } = get();
    if (!token) {
      setOpenedModals({ mustLogin: true });
      return;
    }

    if (showSidebar) {
      setShowSidebar(false);
    }
    if (opts && opts.ensure === "open") {
      set({ isRigoOpened: true });
      return;
    }
    if (opts && opts.ensure === "close") {
      set({ isRigoOpened: false });
      return;
    }
    set({ isRigoOpened: !isRigoOpened });
  },
  registerTelemetryEvent: (event, data) => {
    const { currentExercisePosition } = get();

    TelemetryManager.registerStepEvent(
      Number(currentExercisePosition),
      event,
      data
    );
  },
  startTelemetry: async () => {
    const {
      configObject,
      bc_token,
      user,
      registerTelemetryEvent,
      environment,
      setOpenedModals,
      currentExercisePosition,
      token,
      checkParams,
      // setRigoContext,
      // toggleRigo,
    } = get();
    if (!bc_token || !configObject) {
      console.error("No token or config found, impossible to start telemetry");
      await ensureMinDuration(get().appLoadStartTime);
      set({ appReady: true });
      return;
    }

    if (!user || !user.id) {
      console.error("No user found, impossible to start telemetry");
      console.log(user, "User");
      await ensureMinDuration(get().appLoadStartTime);
      set({ appReady: true });
      return;
    }

    if (configObject.exercises && configObject.exercises.length > 0) {
      console.log("Starting telemetry");

      const steps: TStep[] = configObject.exercises.map((e, index) => ({
        slug: e.slug,
        position: e.position || index,
        files: e.files,
        ai_interactions: [],
        compilations: [],
        tests: [],
        is_testeable: e.graded || false,
        testeable_elements: [],
        is_completed: false,
        sessions: [],
        quiz_submissions: [],
        user_skipped: false,
      }));
      const agent =
        environment === "localhost"
          ? configObject.config?.editor.agent
          : "cloud";
      const tutorialSlug = configObject.config?.slug || "";
      const STORAGE_KEY = "TELEMETRY";

      if (!configObject.config.telemetry) {
        console.error("No telemetry urls found in config");
        await ensureMinDuration(get().appLoadStartTime);
        set({ appReady: true });
        return;
      }

      if (!steps || steps.length === 0) {
        console.error("No steps found in config, telemetry won't start");
        await ensureMinDuration(get().appLoadStartTime);
        set({ appReady: true });
        return;
      }

      TelemetryManager.urls = configObject.config.telemetry;

      const params = checkParams({ justReturn: true });

      // For cloud agent: pre-fetch telemetry with discriminated status so the
      // UI can show a blocking loading screen instead of silently creating a
      // blank blob when the GET fails.
      let prefetchedServerTelemetry: Parameters<typeof TelemetryManager.start>[5] = undefined;
      if (agent === "cloud" && token && user.id) {
        set({ telemetryFetchStatus: "loading" });
        const fetchResult = await fetchTelemetryWithStatus({
          userId: String(user.id),
          packageSlug: tutorialSlug,
          rigoToken: token,
        });

        if (fetchResult.status === "timeout" || fetchResult.status === "server_error") {
          if (environment !== "creatorWeb") {
            const isTimeout = fetchResult.status === "timeout";
            set({
              telemetryFetchStatus: fetchResult.status,
              appLoadingError: {
                titleKey: isTimeout ? "telemetry-timeout-title" : "telemetry-server-error-title",
                descriptionKey: isTimeout ? "telemetry-timeout-description" : "telemetry-server-error-description",
                actions: [
                  { label: "telemetry-reload", action: () => window.location.reload(), style: "primary" as const },
                  { label: "telemetry-continue-anyway", action: () => void get().proceedWithTelemetry(), style: "ghost" as const },
                ],
              },
            });
            return;
          }
          set({ telemetryFetchStatus: fetchResult.status });
        }

        prefetchedServerTelemetry = fetchResult.status === "ok" ? fetchResult.data : null;
      }

      const skipDuplicateBootstrap =
        TelemetryManager.started && TelemetryManager.current != null;

      try {
        await TelemetryManager.start(agent, steps, tutorialSlug, STORAGE_KEY, {
          token: bc_token,
          user_id: String(user.id),
          fullname: user.first_name + " " + user.last_name,
          rigo_token: token,
          cohort_id: params.cohort_id || "",
          academy_id: params.academy_id || "",
        }, prefetchedServerTelemetry);
        const pkgId = get().packageId;
        if (pkgId != null) {
          TelemetryManager.mergePackageIdIfMissing(pkgId);
        }
        set({ telemetryReady: true, telemetryFetchStatus: "ready" });
        await ensureMinDuration(get().appLoadStartTime);
        set({ appReady: true });
      } catch (error) {
        console.error("Failed to start telemetry", error);
        set({
          telemetryReady: false,
          appLoadingError: {
            titleKey: "telemetry-generic-error-title",
            descriptionKey: "telemetry-generic-error-description",
            actions: [
              { label: "app-loading-retry", action: () => get().startTelemetry(), style: "primary" as const },
              { label: "telemetry-continue-anyway", action: () => void get().proceedWithTelemetry(), style: "ghost" as const },
            ],
          },
        });
        return;
      }

      _afterTelemetryStarted(agent, steps, skipDuplicateBootstrap, setOpenedModals, registerTelemetryEvent, currentExercisePosition);
    } else {
      await ensureMinDuration(get().appLoadStartTime);
      set({ appReady: true });
    }
  },

  proceedWithTelemetry: async () => {
    const {
      configObject,
      bc_token,
      user,
      registerTelemetryEvent,
      environment,
      setOpenedModals,
      currentExercisePosition,
      token,
      checkParams,
    } = get();

    if (!bc_token || !configObject || !user?.id) {
      console.error("proceedWithTelemetry: missing required store values");
      set({ appReady: true });
      return;
    }

    if (!configObject.exercises || configObject.exercises.length === 0) {
      set({ appReady: true });
      return;
    }
    if (!configObject.config.telemetry) {
      set({ appReady: true });
      return;
    }

    const steps: TStep[] = configObject.exercises.map((e, index) => ({
      slug: e.slug,
      position: e.position || index,
      files: e.files,
      ai_interactions: [],
      compilations: [],
      tests: [],
      is_testeable: e.graded || false,
      testeable_elements: [],
      is_completed: false,
      sessions: [],
      quiz_submissions: [],
      user_skipped: false,
    }));
    const agent =
      environment === "localhost"
        ? configObject.config?.editor.agent
        : "cloud";
    const tutorialSlug = configObject.config?.slug || "";
    const STORAGE_KEY = "TELEMETRY";

    TelemetryManager.urls = configObject.config.telemetry;
    const params = checkParams({ justReturn: true });
    const skipDuplicateBootstrap =
      TelemetryManager.started && TelemetryManager.current != null;

    try {
      // null as prefetched: server data is unavailable, reconcile from localStorage only.
      await TelemetryManager.start(agent, steps, tutorialSlug, STORAGE_KEY, {
        token: bc_token,
        user_id: String(user.id),
        fullname: user.first_name + " " + user.last_name,
        rigo_token: token,
        cohort_id: params.cohort_id || "",
        academy_id: params.academy_id || "",
      }, null);
      const pkgId = get().packageId;
      if (pkgId != null) {
        TelemetryManager.mergePackageIdIfMissing(pkgId);
      }
      set({ telemetryReady: true, telemetryFetchStatus: "ready" });
      await ensureMinDuration(get().appLoadStartTime);
      set({ appReady: true, appLoadingError: null });
    } catch (error) {
      console.error("proceedWithTelemetry: failed to start telemetry", error);
      set({
        telemetryReady: false,
        appLoadingError: {
          titleKey: "telemetry-generic-error-title",
          descriptionKey: "telemetry-generic-error-description",
          actions: [
            { label: "telemetry-reload", action: () => window.location.reload(), style: "primary" as const },
          ],
        },
      });
      return;
    }

    _afterTelemetryStarted(agent, steps, skipDuplicateBootstrap, setOpenedModals, registerTelemetryEvent, currentExercisePosition);
  },

  ensureTelemetryStarted: () => {
    return get().startTelemetry();
  },
  setRigoContext: (context) => {
    const { rigoContext } = get();
    set({ rigoContext: { ...rigoContext, ...context } });
  },
  setShowSidebar: (show) => {
    const { isRigoOpened, toggleRigo } = get();
    if (isRigoOpened) {
      toggleRigo({ ensure: "close" });
    }
    set({ showSidebar: show });
  },
  setUser: (user) => {
    set({ user });
  },
  useConsumable: async (consumableSlug): Promise<boolean> => {
    const { bc_token, userConsumables } = get();
    if (!bc_token) {
      return false;
    }

    const consumableKeys = {
      "ai-conversation-message": "ai_conversation_message",
      "ai-compilation": "ai_compilation",
      "ai-generation": "ai_generation",
    };

    const consumableKey = consumableKeys[consumableSlug];

    if (userConsumables[consumableKey] === 0) {
      return false;
    }

    if (userConsumables[consumableKey] === undefined) {
      return false;
    }

    if (userConsumables[consumableKey] < 0) {
      console.log(
        "User consumable is less than 0, it should be a bootcamp student"
      );

      return false;
    }

    const result = await useConsumableCall(bc_token, consumableSlug);

    if (result) {
      set({
        userConsumables: {
          ...userConsumables,
          [consumableKey]: userConsumables[consumableKey] - 1,
        },
      });
    }
    return result;
  },
  refreshUserConsumables: async () => {
    const { bc_token } = get();

    if (!bc_token) {
      return undefined;
    }
    const consumables = await getConsumables(bc_token);
    const userConsumables = {
      ai_compilation: countConsumables(consumables, "ai-compilation"),
      ai_conversation_message: countConsumables(
        consumables,
        "ai-conversation-message"
      ),
      ai_generation: countConsumables(consumables, "ai-generation"),
    };

    set({ userConsumables });
    return userConsumables;
  },
  ensureAiCompilations: async () => {
    if (consumablesCheckInFlight) {
      return null;
    }
    consumablesCheckInFlight = true;
    try {
      await get().refreshUserConsumables();
    } catch (error) {
      console.error(
        "Error refreshing consumables, using the cached balance:",
        describeError(error)
      );
    } finally {
      consumablesCheckInFlight = false;
    }
    return hasAiCompilations(get().userConsumables);
  },
  getUserConsumables: async () => {
    const { environment, checkParams, refreshUserConsumables } = get();

    const userConsumables = await refreshUserConsumables();
    if (!userConsumables) {
      return;
    }
    const { ai_compilation, ai_conversation_message, ai_generation } =
      userConsumables;

    console.table({ ai_compilation, ai_conversation_message, ai_generation });

    const isCreator = environment === "creatorWeb";

    set({ isCreator });

    const params = checkParams({ justReturn: true });
    if (isCreator) {
      if (params.mode && params.mode === "teacher") {
        set({ mode: "creator" });
      }
    }

    if (params.token) {
      const withoutToken = { ...params };
      delete withoutToken.token;
      setQueryParams({ ...withoutToken });
    }

    return { ai_compilation, ai_conversation_message, ai_generation };
  },
  reportEnrichDataLayer: (event: string, extraData: object) => {
    const {
      configObject,
      agent,
      isIframe,
      user,
      language,
      currentExercisePosition,
      getCurrentExercise,
    } = get();
    reportDataLayer({
      dataLayer: {
        event,
        method: "learnpack",
        asset_slug: configObject?.config?.slug || "unknown",
        path: window.location.href,
        iframe: isIframe,
        user_id: user?.id || "anonymous",
        content_type: "exercise",
        current_step_index: Number(currentExercisePosition),
        current_step_slug: getCurrentExercise().slug,
        agent,
        language,
        ...extraData,
      },
    });
  },
  displayTestButton: DEV_MODE,
  telemetryReady: false,
  telemetryFetchStatus: "idle" as TTelemetryFetchStatus,
  appReady: false,
  appLoadingError: null as TAppLoadingError | null,
  appLoadStartTime: 0,
  getTelemetryStep: async (stepPosition: number) => {
    return await FetchManager.getTelemetryStep(stepPosition);
  },

  setMode: (mode) => {
    set({ mode });
  },
  markdownEditorEnabled: false,
  setMarkdownEditorEnabled: (enabled: boolean) => set({ markdownEditorEnabled: enabled }),

  markdownDraftDirty: false,
  setMarkdownDraftDirty: (dirty: boolean) => set({ markdownDraftDirty: dirty }),

  pendingDiscard: null,

  // Run `confirm` straight away unless the markdown draft has unsaved edits, in
  // which case park it and let the confirmation modal decide its fate. Callers
  // stay synchronous and do not need to know whether a prompt was shown; those
  // that leave state pending pass `cancel` to unwind it.
  requestMarkdownDraftDiscard: (confirm: () => void, cancel?: () => void) => {
    const { markdownDraftDirty, pendingDiscard } = get();
    if (!markdownDraftDirty) {
      confirm();
    } else if (pendingDiscard) {
      // A prompt is already open (the modal does not trap focus, so a second
      // exit can still be triggered). Unwind the newcomer rather than clobber
      // the parked one, whose caller may be waiting on its cancel.
      cancel?.();
    } else {
      set({ pendingDiscard: { confirm, cancel } });
    }
  },

  resolveMarkdownDraftDiscard: (confirmed: boolean) => {
    const pending = get().pendingDiscard;
    set({ pendingDiscard: null });
    if (!pending) return;
    if (confirmed) {
      // Clear before running: it both stops the next exit attempt prompting
      // again and lets the editor resynchronise its draft from the lesson.
      set({ markdownDraftDirty: false });
      pending.confirm();
    } else {
      pending.cancel?.();
    }
  },

  getSidebar: async () => {
    const { token } = get();
    const sidebar = await FetchManager.getSidebar(token);
    set({ sidebar });
    return sidebar;
  },

  setPendingTranslations: (translations: TLanguageTranslation[] | ((prev: TLanguageTranslation[]) => TLanguageTranslation[])) => {
    console.log(translations, "translations from setPendingTranslations");

    if (typeof translations === 'function') {
      const { pendingTranslations } = get();
      set({ pendingTranslations: translations(pendingTranslations) });
    } else {
      set({ pendingTranslations: translations });
    }
  },

  updateTranslationStatus: (languageCode: string, status: TTranslationStatus, error?: string) => {
    const { pendingTranslations } = get();
    set({
      pendingTranslations: pendingTranslations.map(t =>
        t.code === languageCode
          ? { ...t, status, completedAt: status === "completed" ? Date.now() : t.completedAt, error }
          : t
      ),
    });
  },
  uploadFileToCourse: async (file: File, destination: string) => {
    const { configObject } = get();
    const courseSlug = configObject.config.slug;

    if (!courseSlug) {
      throw new Error("Course slug not found");
    }

    const content = await file.text();
    const fullDestination = `courses/${courseSlug}/${destination}`;

    const response = await fetch(`${FetchManager.HOST}/upload`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        content,
        destination: fullDestination,
      }),
    });

    if (!response.ok) {
      throw new Error(`Failed to upload file: ${response.statusText}`);
    }

    return await response.text();
  },

  test: async () => {
    FetchManager.logout()

  },

  addVideoTutorial: async (videoTutorial: string) => {
    const { getCurrentExercise, language } = get();
    const readme = await FetchManager.getReadme(
      getCurrentExercise().slug,
      language
    );
    let newAttributes = readme.attributes;
    newAttributes.tutorial = videoTutorial;

    const newReadme = remakeMarkdown(newAttributes, readme.body);

    await FetchManager.replaceReadme(
      getCurrentExercise().slug,
      language,
      newReadme
    );

    set({
      videoTutorial: videoTutorial,
      showVideoTutorial: true,
    });
  },

  removeVideoTutorial: async () => {
    const { getCurrentExercise, language } = get();
    const readme = await FetchManager.getReadme(
      getCurrentExercise().slug,
      language
    );
    let newAttributes = readme.attributes;
    newAttributes.tutorial = undefined;

    const newReadme = remakeMarkdown(newAttributes, readme.body);

    await FetchManager.replaceReadme(
      getCurrentExercise().slug,
      language,
      newReadme
    );

    set({
      videoTutorial: "",
      showVideoTutorial: false,
    });
  },

  replaceInReadme: async (newText: string, startPosition, endPosition) => {
    const {
      getCurrentExercise,
      language,
      historyVersion,
    } = get();

    try {
      // Get the CURRENT state (before the change) - this will be saved in history
      const currentReadme = await FetchManager.getReadme(
        getCurrentExercise().slug,
        language
      );

      const currentFullContent = remakeMarkdown(currentReadme.attributes, currentReadme.body);

      let body: string = currentReadme.body;

      body =
        body.slice(0, startPosition.offset) +
        newText +
        body.slice(endPosition.offset);

      const newReadme = remakeMarkdown(currentReadme.attributes, body);

      // Save previous content for rollback
      const previousContent = get().currentContent;

      // Optimistic update
      set({
        currentContent: removeFrontMatter(newReadme),
      });

      // Save with version - always send CURRENT content to save in history
      const result = await FetchManager.replaceReadme(
        getCurrentExercise().slug,
        language,
        newReadme,
        false, // skipSyncNotification
        historyVersion,
        currentFullContent
      );

      // Verify result
      if (!result || result.success === false) {
        toast.error("Failed to save changes. Please try again.");

        // Rollback
        set({
          currentContent: previousContent,
        });

        return { success: false };
      }

      // Update version and history status
      if (result.version) {
        set({ historyVersion: result.version });
      }
      await get().updateHistoryStatus();

      // Confirm with server
      const editedReadme = await FetchManager.getReadme(
        getCurrentExercise().slug,
        language
      );

      set({
        currentContent: editedReadme.body,
      });

      return { success: true };
    } catch (error: any) {
      toast.error("An error occurred while saving. Please try again.");
      console.error("⏮️  HISTORY: Error in replaceInReadme:", error);

      // Reload from server
      try {
        const freshReadme = await FetchManager.getReadme(
          getCurrentExercise().slug,
          language
        );
        set({
          currentContent: freshReadme.body,
        });
        await get().updateHistoryStatus();
      } catch (reloadError) {
        toast.error("Failed to reload content. Please refresh the page.");
      }

      return { success: false, error };
    }
  },

  getPortion: (startPoint: number, endPoint: number) => {
    const { currentContent } = get();
    return currentContent.slice(startPoint, endPoint);
  },

  moveBlock: async (
    sourceStart: number,
    sourceEnd: number,
    targetStart: number
  ) => {
    const { getCurrentExercise, language, historyVersion } = get();
    const readme = await FetchManager.getReadme(
      getCurrentExercise().slug,
      language
    );
    
    // Get current content BEFORE the change to save in history
    const currentFullContent = remakeMarkdown(readme.attributes, readme.body);
    
    let body: string = readme.body;

    if (sourceStart === targetStart || sourceStart >= sourceEnd) {
      return;
    }

    const sourceContent = body.slice(sourceStart, sourceEnd);

    if (targetStart < sourceStart) {
      body =
        body.slice(0, targetStart) +
        " \n\n" +
        sourceContent +
        " \n\n" +
        body.slice(targetStart, sourceStart) +
        body.slice(sourceEnd);
    } else {
      body =
        body.slice(0, sourceStart) +
        body.slice(sourceEnd, targetStart) +
        " \n\n" +
        sourceContent +
        " \n\n" +
        body.slice(targetStart);
    }

    const newReadme = remakeMarkdown(readme.attributes, body);

    set({
      currentContent: removeFrontMatter(newReadme),
    });

    // Save with history - pass versionId and contentToSaveInHistory
    const result = await FetchManager.replaceReadme(
      getCurrentExercise().slug,
      language,
      newReadme,
      false,
      historyVersion,
      currentFullContent // Content BEFORE the change
    );

    // Update version and history status
    if (result && result.version) {
      set({ historyVersion: result.version });
    }
    await get().updateHistoryStatus();

    const editedReadme = await FetchManager.getReadme(
      getCurrentExercise().slug,
      language
    );

    set({
      currentContent: editedReadme.body,
    });
  },

  insertBeforeOrAfter: async (
    newMarkdown: string,
    position: string,
    cutPosition: number
  ) => {
    const { getCurrentExercise, language } = get();
    const readme = await FetchManager.getReadme(
      getCurrentExercise().slug,
      language
    );
    let body: string = readme.body;

    if (position === "before") {
      body =
        body.slice(0, cutPosition) +
        " \n\n" +
        newMarkdown +
        " \n\n" +
        body.slice(cutPosition);
    } else if (position === "after") {
      body =
        body.slice(0, cutPosition) +
        " \n\n" +
        newMarkdown +
        " \n\n" +
        body.slice(cutPosition);
    }

    const newReadme = remakeMarkdown(readme.attributes, body);

    set({
      currentContent: removeFrontMatter(newReadme),
    });

    // Get current content to save in history
    const currentFullContent = remakeMarkdown(readme.attributes, readme.body);
    const historyVersion = get().historyVersion;

    const result = await FetchManager.replaceReadme(
      getCurrentExercise().slug,
      language,
      newReadme,
      false, // skipSyncNotification
      historyVersion,
      currentFullContent
    );

    // Update version if returned
    if (result && result.version) {
      set({ historyVersion: result.version });
    }
    await get().updateHistoryStatus();

    const editedReadme = await FetchManager.getReadme(
      getCurrentExercise().slug,
      language
    );

    set({
      currentContent: editedReadme.body,
    });
  },
  initRigoAI: () => {
    const { token, environment, mode } = get();

    if (!token) {
      console.error("No token found, initializing RigoAI failed");
      return;
    }

    const purposeSlug = isWebStudentEnvironment(environment, mode)
      ? "learnpack-ai-tutor"
      : "learnpack-lesson-writer";

    console.log("Initializing RigoAI with purpose slug", purposeSlug);

    RigoAI.init({
      chatHash: "529ca5a219084bc7b93c172ad78ef92a",
      purposeSlug,
      userToken: token,
      context:
        "You are a helpful teacher assistant. Please provide your responses always in MARKDOWN. ",
    });
  },
  setEditingContent: (content) => {
    set({ editingContent: content });
  },

  // History management actions
  setHistoryVersion: (version: string) => {
    set({ historyVersion: version });
  },

  updateHistoryStatus: async () => {
    const { getCurrentExercise, language, configObject } = get();
    const exerciseSlug = getCurrentExercise().slug;
    const courseSlug = configObject?.config?.slug;

    if (!courseSlug || !exerciseSlug) {
      return;
    }

    try {
      const response = await fetch(
        `${FetchManager.HOST}/exercise/${exerciseSlug}/history/status?slug=${courseSlug}&lang=${language}`
      );

      if (!response.ok) {
        return;
      }

      const status = await response.json();

      if (status.available) {
        set({
          canUndo: status.canUndo,
          canRedo: status.canRedo,
          historyVersion: status.version,
        });
      }
    } catch (error) {
      console.error("⏮️  HISTORY: Error updating history status:", error);
    }
  },

  performUndo: async () => {
    const {
      getCurrentExercise,
      language,
      historyVersion,
      isUndoRedoInProgress,
      configObject,
    } = get();

    if (isUndoRedoInProgress) {
      return;
    }

    const courseSlug = configObject?.config?.slug;
    if (!courseSlug) {
      return;
    }

    set({ isUndoRedoInProgress: true });

    try {
      // Get current README content to send to backend
      const readme = await FetchManager.getReadme(
        getCurrentExercise().slug,
        language
      );
      const fullContent = remakeMarkdown(readme.attributes, readme.body);

      const response = await fetch(
        `${FetchManager.HOST}/exercise/${getCurrentExercise().slug}/history/undo`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            courseSlug,
            currentContent: fullContent,
            versionId: historyVersion,
            lang: language,
          }),
        }
      );

      if (!response.ok) {
        const error = await response.json();

        console.error("⏮️  HISTORY: Undo request failed:", error);

        if (response.status === 409) {
          toast.error("Version conflict. Refreshing content...");
          await get().fetchReadme();
          await get().updateHistoryStatus();
          return;
        }

        throw new Error(error.message || "Undo failed");
      }

      const { content, version } = await response.json();


      set({
        currentContent: removeFrontMatter(content),
        historyVersion: version,
      });

      await get().updateHistoryStatus();

      toast.success("Change undone");
    } catch (error: any) {
      console.error("⏮️  HISTORY: Undo failed:", error);
      toast.error(error.message || "Failed to undo changes");
    } finally {
      set({ isUndoRedoInProgress: false });
    }
  },

  performRedo: async () => {
    const {
      getCurrentExercise,
      language,
      historyVersion,
      isUndoRedoInProgress,
      configObject,
    } = get();

    if (isUndoRedoInProgress) {
      return;
    }

    const courseSlug = configObject?.config?.slug;
    if (!courseSlug) {
      return;
    }

    set({ isUndoRedoInProgress: true });

    try {
      // Get current README content to send to backend
      const readme = await FetchManager.getReadme(
        getCurrentExercise().slug,
        language
      );
      const fullContent = remakeMarkdown(readme.attributes, readme.body);

      const response = await fetch(
        `${FetchManager.HOST}/exercise/${getCurrentExercise().slug}/history/redo`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            courseSlug,
            currentContent: fullContent,
            versionId: historyVersion,
            lang: language,
          }),
        }
      );

      if (!response.ok) {
        const error = await response.json();

        console.error("⏮️  HISTORY: Redo request failed:", error);

        if (response.status === 409) {
          toast.error("Version conflict. Refreshing content...");
          await get().fetchReadme();
          await get().updateHistoryStatus();
          return;
        }

        throw new Error(error.message || "Redo failed");
      }

      const { content, version } = await response.json();


      set({
        currentContent: removeFrontMatter(content),
        historyVersion: version,
      });

      await get().updateHistoryStatus();

      toast.success("Change redone");
    } catch (error: any) {
      console.error("⏮️  HISTORY: Redo failed:", error);
      toast.error(error.message || "Failed to redo changes");
    } finally {
      set({ isUndoRedoInProgress: false });
    }
  },
}));

export default useStore;
