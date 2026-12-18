import { slugify } from "./lib";
import { Lesson, TSyncNotification } from "./storeTypes";

/**
 * Finds the syllabus lesson of a step folder: by uid first, then by the
 * folder name the server builds from id and title. Same order as the
 * server's findSyllabusLesson (learnpack-cli, utils/descriptions/workList.ts).
 */
export function findLessonForStep(
  lessons: Lesson[] | undefined,
  slug: string
): Lesson | undefined {
  return lessons?.find(
    (lesson) =>
      lesson.uid === slug || slugify(lesson.id + "-" + lesson.title) === slug
  );
}

// The same limits as the server (learnpack-cli, utils/stepActivity.ts), so
// the UI disables renaming exactly when the server would refuse it.
const TRANSLATION_IN_FLIGHT_MS = 15 * 60 * 1000;
const SYNC_PROCESSING_TIMEOUT_MS = 3 * 60 * 1000;

export type StepBusyReason = "generating" | "translating" | "syncing";

export type StepBusy = {
  reason: StepBusyReason;
  // The languages being written, for "translating".
  languages: string[];
};

// README.md is filed as "en" or "us".
const hasReadme = (readmeLanguages: string[], language: string) =>
  readmeLanguages.includes(language) ||
  ((language === "en" || language === "us") &&
    (readmeLanguages.includes("en") || readmeLanguages.includes("us")));

/**
 * Whether a step has work running that writes into its folder, so the
 * server refuses to rename it (409 STEP_BUSY).
 * @param lesson - The syllabus lesson of the step, if any.
 * @param slug - The step folder.
 * @param syncNotifications - The course's synchronizations.
 * @param readmeLanguages - The languages the step has a README in.
 * @param now - The current time.
 * @returns Why the step is busy, or null when it is idle.
 */
export function getStepBusyReason(
  lesson: Lesson | undefined,
  slug: string,
  syncNotifications: TSyncNotification[],
  readmeLanguages: string[],
  now = Date.now()
): StepBusy | null {
  if (lesson?.status === "GENERATING" || lesson?.status === "PENDING") {
    return { reason: "generating", languages: [] };
  }

  const translating = Object.entries(lesson?.translations || {})
    .filter(
      ([language, entry]) =>
        Boolean(entry?.startedAt) &&
        !entry.completedAt &&
        !entry.error &&
        now - entry.startedAt < TRANSLATION_IN_FLIGHT_MS &&
        !hasReadme(readmeLanguages, language)
    )
    .map(([language]) => language);
  if (translating.length > 0) {
    return { reason: "translating", languages: translating };
  }

  const syncing = syncNotifications.some(
    (notification) =>
      notification.lessonSlug === slug &&
      notification.status === "processing" &&
      now - (notification.processingLastUpdate || notification.updatedAt) <=
        SYNC_PROCESSING_TIMEOUT_MS
  );
  if (syncing) {
    return { reason: "syncing", languages: [] };
  }

  return null;
}
