import { useEffect, useRef, useState } from "react";
import { svgs } from "../../../assets/svgs";
import useStore from "../../../utils/store";
import SimpleButton from "../../mockups/SimpleButton";
import { useTranslation } from "react-i18next";
import toast from "react-hot-toast";
import {
  createStep,
  deleteExercise,
  renameExercise,
  synchronizeSyllabus,
} from "../../../utils/creator";
import { FetchManager } from "../../../managers/fetchManager";
import { Syllabus, TMode } from "../../../utils/storeTypes";
import { DEV_MODE, slugify, getLessonDisplayInfo } from "../../../utils/lib";
import { eventBus } from "../../../managers/eventBus";
import { Loader } from "../../composites/Loader/Loader";
import { Modal } from "@/components/mockups/Modal";
import { GitHubActions } from "./GitHubActions";
import { RigoMessage } from "@/components/Creator/RealtimeImage";
import { AutoResizeTextarea } from "@/components/composites/AutoResizeTextarea/AutoResizeTextarea";
import TelemetryManager from "@/managers/telemetry";
import { Icon } from "@/components/Icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { LessonSearch } from "./LessonSearch";
import { getLessonsLoad } from "./lessonsLoad";
import { getLessonKind, hasQuestions, isCodeChallenge } from "@/utils/lessonKind";
import { LessonStatusIcon } from "./LessonStatusIcon";
import { findLessonForStep, getStepBusyReason, StepBusy } from "@/utils/stepActivity";
import axios from "axios";
interface IExerciseList {
  closeSidebar: () => void;
  mode: "creator" | "student";
}

type CheckTitleResult = {
  isValid: boolean;
  fixedTitle: string | null;
  error: string | null;
};

const fixTitleFormat = (title: string): CheckTitleResult => {
  const match = title.match(/^(\d{1,2})(?:\.(\d{1,2}))?\s*-\s*(.+)$/);

  if (!match) return { isValid: false, fixedTitle: null, error: "invalidTitleFormatExplanation" }; // Invalid format, cannot be fixed

  let [_, mainIndex, decimalPart, text] = match;

  // Ensure main index is two digits
  mainIndex = mainIndex.padStart(2, "0");

  // Normalize the text: remove extra spaces, convert to lowercase, and replace spaces with "-"
  text = text.trim().replace(/\s+/g, "-").toLowerCase();

  // Ensure decimal part is at most two digits
  if (decimalPart) {
    decimalPart = decimalPart.substring(0, 2);
    return { isValid: true, fixedTitle: `${mainIndex}.${decimalPart}-${text}`, error: null };
  }

  return { isValid: true, fixedTitle: `${mainIndex}-${text}`, error: null };
};

const getExerciseIndexFromTitle = (title: string): string => {
  const match = title.match(/^(\d{1,2})(?:\.(\d{1,2}))?\s*-\s*(.+)$/);
  if (!match) return "00";

  // If there's a decimal part, concatenate it
  return match[2] !== undefined ? `${match[1]}.${match[2]}` : match[1];
};

function incrementDecimalPart(numberStr: string): string {
  let parts = numberStr.split(".");

  if (parts.length === 2) {
    parts[1] = (parseInt(parts[1], 10) + 1).toString();
  } else {
    parts.push("1");
  }

  return parts.join(".");
}

const AddExerciseButton = ({
  prevExercise,
}: {
  prevExercise: any;
}) => {
  const { token, fetchExercises, getSidebar, getSyllabus } = useStore((state) => ({
    token: state.token,
    fetchExercises: state.fetchExercises,
    getSidebar: state.getSidebar,
    getSyllabus: state.getSyllabus,
  }));
  const [isAdding, setIsAdding] = useState(false);
  const exerciseIndexRef = useRef<HTMLDivElement>(null);
  const [description, setDescription] = useState("");
  const { t } = useTranslation();

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDescription(e.target.value);
  };

  const handleGenerate = async () => {
    const toastId = toast.loading(t("generatingExercise"));
    const stepIndex = exerciseIndexRef.current?.innerText as string;

    try {
      await createStep(
        token,
        description,
        stepIndex
      );
      toast.success(t("exerciseGenerated"), { id: toastId });

      setIsAdding(false);
      await fetchExercises();
      await getSidebar();
      await getSyllabus();
    }
    catch (error) {
      toast.error(t("errorGeneratingExercise"), { id: toastId });
    }
  };

  return (
    <>
      {isAdding ? (
        <Modal outsideClickHandler={() => setIsAdding(!isAdding)}>
          <RigoMessage message={t("addExerciseHelpText")} />
          <div className=" bg-soft-blue rounded padding-small w-100 flex-x gap-small">
            <div
              ref={exerciseIndexRef}
              className="exercise-circle"
              contentEditable={true}
            >
              {incrementDecimalPart(
                getExerciseIndexFromTitle(prevExercise.title) as string
              )}
            </div>
            <AutoResizeTextarea
              className="w-100 rounded padding-small"
              defaultValue={description}
              onChange={handleInputChange}
              placeholder={t("exerciseDescription")}
            />


          </div>
          <div className="flex-x justify-center gap-small align-center">
            <SimpleButton
              extraClass="bg-blue-rigo text-white padding-small rounded"
              svg={svgs.rigoSoftBlue}
              text={t("generate")}
              action={handleGenerate}
            />
            <SimpleButton
              extraClass="bg-gray text-black padding-small rounded"
              text={t("cancel")}
              action={() => setIsAdding(!isAdding)}
            />
          </div>
        </Modal>
      ) : (
        <SimpleButton
          extraClass="scale-on-hover padding-small rounded"
          svg={svgs.plus}
          title={t("add-exercise-tooltip")}
          action={() => setIsAdding(!isAdding)}
        />
      )}
    </>
  );
};

export default function ExercisesList({ closeSidebar, mode }: IExerciseList) {
  const {
    exercises,
    getSidebar,
    getSyllabus,
    sidebar,
    token,
    language,
    syllabus,
  } = useStore((state) => ({
    exercises: state.exercises,
    getSidebar: state.getSidebar,
    getSyllabus: state.getSyllabus,
    sidebar: state.sidebar,
    token: state.token,
    language: state.language,
    syllabus: state.syllabus,
  }));
  const inputLanguageRef = useRef<HTMLInputElement>(null);

  const { t } = useTranslation();

  const [selectedExercises, setSelectedExercises] = useState<string[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  // Whether each lesson's README has questions, by slug. A lesson whose README
  // failed to load is left out.
  const [questionsBySlug, setQuestionsBySlug] = useState<Record<
    string,
    boolean
  > | null>(null);

  // The questions are written in the READMEs, so they are read from the same
  // download the lesson search uses
  useEffect(() => {
    if (mode !== "student" || !exercises || exercises.length === 0) return;
    let active = true;
    getLessonsLoad()
      .promise.then((lessons) => {
        if (!active) return;
        const questions: Record<string, boolean> = {};
        for (const lesson of lessons) {
          if (!lesson.error) questions[lesson.slug] = hasQuestions(lesson.body);
        }
        setQuestionsBySlug(questions);
      })
      .catch((error) => {
        console.error("Error loading the lessons to find their questions", error);
      });
    return () => {
      active = false;
    };
  }, [mode, language, exercises]);

  if (!exercises || exercises.length === 0) return null;

  const handleSelect = (slug: string) => {
    if (selectedExercises.includes(slug)) {
      setSelectedExercises((prev) => prev.filter((item) => item !== slug));
    } else {
      setSelectedExercises((prev) => [...prev, slug]);
    }
  };

  useEffect(() => {
    if (mode === "student") {
      setSelectedExercises([]);
    }
  }, [mode]);

  useEffect(() => {
    if (Object.keys(sidebar).length === 0) {
      getSidebar();
    }
  }, []);

  const handleTranslate = async () => {
    const toastId = toast.loading(t("translatingExercises"));
    try {
      if (!inputLanguageRef.current) return;
      const languages = inputLanguageRef.current.value;

      if (!languages) {
        toast.error(t("invalidLanguage"), {
          duration: 5000,
          id: toastId,
        });
        return;
      }

      await FetchManager.translateExercises(
        selectedExercises,
        languages,
        language,
        token
      );
      toast.success(t("translationStartedExercisesWillAppearSoon"), { id: toastId });
      setSelectedExercises([]);
    } catch (error) {
      toast.error(t("errorTranslatingExercises"), { id: toastId });
    }
  };

  const handleSyncSyllabus = async () => {
    const toastId = toast.loading("Synchronizing syllabus...");
    try {
      const result = await synchronizeSyllabus();
      
      const totalChanges =
        (result.removedLessons || 0) +
        (result.duplicatesResolved || 0) +
        (result.addedLessons || 0) +
        (result.fixedLessons || 0);

      if (totalChanges > 0) {
        const messages = [];
        if (result.removedLessons > 0) {
          messages.push(`${result.removedLessons} non-existent removed`);
        }
        if (result.duplicatesResolved > 0) {
          messages.push(`${result.duplicatesResolved} duplicate(s) resolved`);
        }
        if (result.addedLessons > 0) {
          messages.push(`${result.addedLessons} added from bucket`);
        }
        if (result.fixedLessons > 0) {
          messages.push(`${result.fixedLessons} status fixed`);
        }
        toast.success(
          `Syllabus synchronized: ${messages.join(", ")}`,
          { id: toastId, duration: 6000 }
        );
      } else {
        toast.success("Syllabus is already in sync!", { id: toastId });
      }
      
      // Refresh sidebar and syllabus
      await getSidebar();
      await getSyllabus();

    } catch (error) {
      toast.error("Error synchronizing syllabus", { id: toastId });
    }
  };

  return (
    <div className="exercise-list">
      {mode === "creator" && DEV_MODE && (
        <div className="padding-small bg-yellow-50 border-b border-yellow-200">
          <SimpleButton
            extraClass="w-100 text-small text-yellow-800 bg-yellow-100 hover:bg-yellow-200 padding-small rounded"
            svg={<Icon name="Settings" size={16} />}
            text="🔧 Sync Syllabus (Dev)"
            action={handleSyncSyllabus}
          />
          <GitHubActions />
        </div>
      )}
      {selectedExercises.length > 0 && (
        <div className="flex-y gap-small align-center">
          <div className="flex-x gap-small align-center bg-1 rounded padding-small w-100">
            <input
              ref={inputLanguageRef}
              type="text"
              placeholder={t("languagesCSV")}
              className="rounded padding-small w-100"
            />
            <SimpleButton
              extraClass=" scale-on-hover rounded"
              svg={svgs.iconCheck}
              title={t("translate")}
              action={handleTranslate}
            />
            <SimpleButton
              extraClass=" scale-on-hover rounded"
              svg={svgs.iconClose}
              title={t("cancel")}
              action={() => setSelectedExercises([])}
            />
          </div>
        </div>
      )}
      <LessonSearch
        closeSidebar={closeSidebar}
        onActiveChange={setIsSearching}
      />
      {!isSearching && exercises.map((ex, index) => (
        <div key={ex.slug + index} className="flex-y align-center">
          <ExerciseCard
            key={ex.slug + index}
            {...ex}
            closeSidebar={closeSidebar}
            mode={mode}
            handleSelect={handleSelect}
            selected={selectedExercises.includes(ex.slug)}
            syllabus={syllabus}
            codeChallenge={isCodeChallenge(ex)}
            questions={questionsBySlug?.[ex.slug]}
          />
          {mode === "creator" && (
            <AddExerciseButton
              prevExercise={exercises[index]}
            // exercises={exercises}
            />
          )}
        </div>
      ))}
    </div>
  );
}

interface IExerciseProps {
  position: number;
  title: string;
  done: boolean;
  slug: string;
  graded: boolean;
  mode: TMode;
  closeSidebar: () => void;
  handleSelect: (slug: string) => void;
  selected: boolean;
  syllabus: Syllabus;
  codeChallenge: boolean;
  /** Whether the README has questions; undefined until it is loaded */
  questions: boolean | undefined;
  /** README file by language, as GET /config lists them */
  translations?: Record<string, string>;
}

// The message for a step the server will not rename now.
const busyMessage = (busy: StepBusy, t: ReturnType<typeof useTranslation>["t"]) =>
  t(`step-busy-${busy.reason}`, { languages: busy.languages.join(", ") });

function ExerciseCard({
  title,
  slug,
  position,
  closeSidebar,
  mode,
  handleSelect,
  selected,
  syllabus,
  codeChallenge,
  questions,
  translations,
}: IExerciseProps) {
  const { t } = useTranslation();
  const titleInputRef = useRef<HTMLInputElement>(null);
  const {
    handlePositionChange,
    fetchExercises,
    getCurrentExercise,
    getSidebar,
    getSyllabus,
    sidebar,
    language,
    syncNotifications,
  } = useStore((state) => ({
    handlePositionChange: state.handlePositionChange,
    fetchExercises: state.fetchExercises,
    getCurrentExercise: state.getCurrentExercise,
    getSidebar: state.getSidebar,
    getSyllabus: state.getSyllabus,
    sidebar: state.sidebar,
    language: state.language,
    syncNotifications: state.syncNotifications,
  }));

  const [isEditing, setIsEditing] = useState(false);

  // Get lesson display info (ID and translated/formatted title)
  const { id, formattedTitle } = getLessonDisplayInfo(slug, sidebar, language, title);

  // The number exactly as the folder has it ("03.10", not "3.1"), so editing
  // only the name does not renumber the step by accident.
  const folderNumber = slug.split("-")[0];
  const initialInput = `${folderNumber} ${formattedTitle}`;

  const handleRenameError = async (error: unknown, toastId: string) => {
    const data = axios.isAxiosError(error) ? error.response?.data : undefined;
    if (data?.code === "STEP_BUSY") {
      // The input stays open with what was typed: it can be saved once the
      // work is done.
      toast(
        busyMessage({ reason: data.reason, languages: data.languages || [] }, t),
        { id: toastId, icon: "⏳", duration: 6000 }
      );
      await getSyllabus();
      return;
    }

    if (data?.code === "STEP_EXISTS") {
      toast.error(t("step-exists"), { id: toastId });
      return;
    }

    if (data?.code === "INVALID_STEP_SLUG") {
      toast.error(t("invalidTitleFormatExplanation"), { id: toastId });
      return;
    }

    toast.error(t("errorRenamingExercise"), { id: toastId });
  };

  const handleEdit = async () => {
    if (isEditing) {
      const toastId = toast.loading(t("updatingExercise"));
      let newTitle = titleInputRef.current?.value;
      if (!newTitle) {
        toast.error(t("titleCannotBeEmpty"), { id: toastId });
        return;
      }
      newTitle = newTitle?.trim();
      const typedName = newTitle.replace(/^\d{1,2}(?:\.\d{1,2})?\s*-?\s*/, "").trim();
      newTitle = newTitle.replace(/_/g, "-");
      newTitle = slugify(newTitle);

      const { isValid, fixedTitle, error } = fixTitleFormat(newTitle);
      if (!isValid && error) {
        toast.error(t(error), { id: toastId });
        return;
      }
      if (!fixedTitle) {
        toast.error(t("invalidExerciseName"), { id: toastId });
        return;
      }

      // An untouched name keeps the folder name, whatever language the
      // sidebar shows it in: only the number changes.
      const nameChanged = typedName !== formattedTitle;
      const newNumber = fixedTitle.split("-")[0];
      const newSlug = nameChanged
        ? fixedTitle
        : `${newNumber}-${slug.slice(folderNumber.length + 1)}`;

      if (newSlug === slug) {
        toast.dismiss(toastId);
        setIsEditing(false);
        return;
      }

      try {
        await renameExercise(
          slug,
          newSlug,
          nameChanged ? typedName : undefined,
          nameChanged ? language : undefined
        );
        const wasCurrent = getCurrentExercise()?.slug === slug;
        setIsEditing(false);
        toast.success(t("exerciseRenamed"), { id: toastId });
        await fetchExercises();
        await Promise.all([getSidebar(), getSyllabus()]);
        if (wasCurrent) {
          const newPosition = useStore
            .getState()
            .exercises.findIndex((exercise) => exercise.slug === newSlug);
          if (newPosition !== -1) handlePositionChange(newPosition);
        }
      } catch (e) {
        await handleRenameError(e, toastId);
      }
    } else {
      setIsEditing(true);
      setTimeout(() => {
        titleInputRef.current?.focus();
      }, 100);
    }
  };

  const foundInSyllabus = findLessonForStep(syllabus?.lessons, slug);
  // Generating keeps its own spinner below; translating or syncing leaves the
  // step visible but not renamable until the work is done.
  const busy = getStepBusyReason(
    foundInSyllabus,
    slug,
    syncNotifications,
    Object.keys(translations || {})
  );
  const busyWriting = busy && busy.reason !== "generating" ? busy : null;

  const current = getCurrentExercise();
  const isCurrent = current.slug === slug;

  const [isDone, setIsDone] = useState(() => TelemetryManager.isStepCompleted(position));

  useEffect(() => {
    const handler = (completedPosition: number) => {
      if (completedPosition === position) setIsDone(true);
    };
    // A read-only completion can be undone if live content registers late.
    const undoHandler = (uncompletedPosition: number) => {
      if (uncompletedPosition === position) setIsDone(false);
    };
    eventBus.on("step_completed", handler);
    eventBus.on("step_uncompleted", undoHandler);
    return () => {
      eventBus.off("step_completed", handler);
      eventBus.off("step_uncompleted", undoHandler);
    };
  }, [position]);

  const lessonKind = getLessonKind({
    codeChallenge,
    questions,
    registeredQuiz: Boolean(
      TelemetryManager.current?.steps[position]?.testeable_elements?.some(
        (element) => element.type === "quiz"
      )
    ),
    done: isDone,
  });

  return (
    <div
      className={`exercise-card  ${isCurrent ? "bg-2" : selected ? "bg-1" : "bg-white"
        }`}
      onClick={
        mode === "student"
          ? () => {
            eventBus.emit("position_change", {
              position: position,
            });
            closeSidebar();
          }
          : () => { }
      }
    >
      <div className="z-index-1 flex-x align-center gap-small">
        {mode === "creator" && selected && (
          <SimpleButton
            extraClass="padding-small margin-left-small"
            svg={svgs.checked}
            text=""
            title={t("deselect-exercise-tooltip")}
            action={() => handleSelect(slug)}
          />
        )}
        {mode === "creator" && !selected && (
          <SimpleButton
            extraClass="padding-small margin-left-small"
            svg={svgs.unchecked}
            text=""
            title={t("select-exercise-tooltip")}
            action={() => handleSelect(slug)}
          />
        )}

        {isEditing ? (
          <input
            className="padding-small rounded bg-transparent"
            type="text"
            defaultValue={initialInput}
            ref={titleInputRef}
          // onChange={(e) => setTitle(e.target.value)}
          />
        ) : (
          <div
            className="flex-x gap-small align-center w-100"
            onClick={() => {
              if (mode === "creator") {
                eventBus.emit("position_change", {
                  position: position,
                });
              }
            }}
          >
            <button className="exercise-circle">
              <span>{id}</span>
            </button>
            <span>{formattedTitle}</span>
          </div>
        )}
      </div>

      <div className="flex-x align-center gap-small">
        {foundInSyllabus &&
          !foundInSyllabus.generated &&
          foundInSyllabus.status === "GENERATING" && (
            <>
              <Loader color="gray" extraClass="svg-blue" />
            </>
          )}
        {foundInSyllabus &&
          !foundInSyllabus.generated &&
          foundInSyllabus.status === "PENDING" && (
            <SimpleButton
              extraClass="svg-gray"
              title={t("not-generated-yet")}
              svg={svgs.pause}
            />
          )}
        {mode === "student" && (
          <LessonStatusIcon kind={lessonKind} done={isDone} />
        )}
        {mode === "creator" && busyWriting && !isEditing && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="d-flex align-center svg-gray">
                <Icon
                  name={busyWriting.reason === "translating" ? "Languages" : "RefreshCw"}
                  size={16}
                  className="animate-pulse"
                />
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-[200px]" side="top">
              <p className="whitespace-normal break-words">{busyMessage(busyWriting, t)}</p>
            </TooltipContent>
          </Tooltip>
        )}
        {mode === "creator" &&
          (!foundInSyllabus ||
            (foundInSyllabus && foundInSyllabus.generated)) && (
            <>
              <SimpleButton
                extraClass={busyWriting && !isEditing ? "opacity-50 cursor-not-allowed" : ""}
                svg={isEditing ? svgs.iconCheck : svgs.edit}
                text=""
                title={
                  isEditing
                    ? t("save-changes-tooltip")
                    : busyWriting
                      ? busyMessage(busyWriting, t)
                      : t("edit-exercise-tooltip")
                }
                action={
                  busyWriting && !isEditing
                    ? () => toast(busyMessage(busyWriting, t), { icon: "⏳" })
                    : handleEdit
                }
              />
              <SimpleButton
                extraClass=""
                svg={isEditing ? svgs.iconClose : svgs.trash}
                text=""
                title={isEditing ? t("cancel-edit-tooltip") : t("delete-exercise-tooltip")}
                action={async () => {
                  if (isEditing) {
                    setIsEditing(false);
                    return;
                  }
                  const toastId = toast.loading(t("deletingExercise"));

                  try {
                    await deleteExercise(slug);
                    const currentExercise = getCurrentExercise();
                    if (currentExercise.slug === slug) {
                      handlePositionChange(0);
                    }
                    toast.success(t("exerciseDeleted"), { id: toastId });

                    await fetchExercises();
                    await getSyllabus();
                  } catch (error) {
                    toast.error(t("errorDeletingExercise"), {
                      id: toastId,
                    });
                  }
                }}
                confirmationMessage={isEditing ? undefined : t("sure?")}
              />
            </>
          )}
      </div>
    </div>
  );
}
