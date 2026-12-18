import { describeError } from "./logging";
import axios from "axios";
import { getSlugFromPath, LEARNPACK_LOCAL_URL } from "./lib";

export const createStep = async (
  token: string,
  description: string,
  stepIndex: string
) => {
  try {
    const courseSlug = getSlugFromPath();
    const headers = {
      "x-rigo-token": token,
    };
    const response = await axios.post(
      `${
        LEARNPACK_LOCAL_URL
      }/course/${courseSlug}/create-step`,
      {
        description,
        stepIndex,
      },
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error creating step:", describeError(error));
    throw error;
  }
};

export const deleteExercise = async (slug: string) => {
  try {
    const courseSlug = getSlugFromPath();
    const response = await axios.delete(
      `${
        LEARNPACK_LOCAL_URL
      }/exercise/${slug}/delete?slug=${courseSlug}`
    );
    return response.data;
  } catch (error) {
    console.error("Error deleting exercise:", describeError(error));
    throw error;
  }
};

/**
 * Renames or renumbers a step. The server moves its folder and keeps the
 * syllabus and the sidebar pointing at it.
 * @param slug - The current step folder.
 * @param newSlug - The new folder, "03-name" or "03.1-name".
 * @param title - The new name as typed (case and accents), when it changed.
 * @param titleLanguage - The language the name was typed in.
 * @returns The server response. It throws on 400, 404 and 409; the 409 body
 * carries `code` (STEP_BUSY, STEP_EXISTS) and, for STEP_BUSY, `reason` and
 * `languages`.
 */
export const renameExercise = async (
  slug: string,
  newSlug: string,
  title?: string,
  titleLanguage?: string
) => {
  try {
    const courseSlug = getSlugFromPath();
    const response = await axios.put(
      `${
        LEARNPACK_LOCAL_URL
      }/actions/rename?slug=${courseSlug}`,
      {
        slug,
        newSlug,
        title,
        titleLanguage,
      }
    );
    return response.data;
  } catch (error) {
    console.error("Error renaming exercise:", describeError(error));
    throw error;
  }
};

export const getUserAcademies = async (breathecodeToken: string) => {
  try {
    const headers = {
      "x-breathecode-token": breathecodeToken,
    };
    const response = await axios.get(
      `${LEARNPACK_LOCAL_URL}/actions/academies`,
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error fetching academies:", describeError(error));
    throw error;
  }
};

export type PackageAcademyMode = "select" | "locked" | "conflict";

export type PackageAcademyInfo = {
  isPublished: boolean;
  mode: PackageAcademyMode;
  lockedAcademyId?: number;
  conflictAcademies?: number[];
  warnings?: string[];
};

export const getPackageAcademy = async (
  breathecodeToken: string,
  rigoToken: string,
  slug: string
): Promise<PackageAcademyInfo> => {
  try {
    // The Rigobot token lets the CLI look existing assets up through the
    // package asset_ids instead of guessing their slugs from the title.
    const headers = {
      "x-breathecode-token": breathecodeToken,
      "x-rigo-token": rigoToken,
    };
    const response = await axios.get(
      `${LEARNPACK_LOCAL_URL}/actions/package-academy/${slug}`,
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error fetching package academy:", describeError(error));
    throw error;
  }
};

export const publishTutorial = async (
  breathecodeToken: string,
  rigoToken: string,
  academyId?: number
) => {
  try {
    const slug = getSlugFromPath();
    const headers = {
      "x-breathecode-token": breathecodeToken,
      "x-rigo-token": rigoToken,
    };
    const body: any = {};
    if (academyId !== undefined) {
      body.academyId = academyId;
    }
    const response = await axios.post(
      `${LEARNPACK_LOCAL_URL}/actions/publish/${slug}`,
      body,
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error publishing tutorial:", describeError(error));
    throw error;
  }
};

export const deleteTutorial = async (
  breathecodeToken: string,
  rigoToken: string
) => {
  try {
    const slug = getSlugFromPath();
    const headers = {
      "x-breathecode-token": breathecodeToken,
      "x-rigo-token": rigoToken,
    };
    const response = await axios.delete(
      `${LEARNPACK_LOCAL_URL}/packages/${slug}`,
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error deleting tutorial:", describeError(error));
    throw error;
  }
};

export const updateCourseTitle = async (
  rigoToken: string,
  language: string,
  title: string
) => {
  try {
    const courseSlug = getSlugFromPath();
    const headers = {
      "x-rigo-token": rigoToken,
    };
    const response = await axios.post(
      `${LEARNPACK_LOCAL_URL}/actions/update-title?slug=${courseSlug}`,
      {
        language,
        title,
      },
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error updating course title:", describeError(error));
    throw error;
  }
};

export const synchronizeSyllabus = async () => {
  try {
    const courseSlug = getSlugFromPath();
    const response = await axios.post(
      `${LEARNPACK_LOCAL_URL}/actions/synchronize-syllabus?slug=${courseSlug}`
    );
    return response.data;
  } catch (error) {
    console.error("Error synchronizing syllabus:", describeError(error));
    throw error;
  }
};

export const synchronizeLessonFiles = async (
  lessonSlug: string
): Promise<{ removedCount: number; keptCount: number; movedCount?: number }> => {
  try {
    const courseSlug = getSlugFromPath();
    const response = await axios.post<{
      removedCount: number;
      keptCount: number;
      movedCount?: number;
    }>(
      `${LEARNPACK_LOCAL_URL}/actions/synchronize-lesson-files?slug=${courseSlug}`,
      { lessonSlug }
    );
    return response.data as {
      removedCount: number;
      keptCount: number;
      movedCount?: number;
    };
  } catch (error) {
    console.error("Error synchronizing lesson files:", describeError(error));
    throw error;
  }
};

// app.post(
//   "/actions/continue-generating/:courseSlug/:position",
//   async (req, res) => {
//     const { courseSlug, position } = req.params
//     const rigoToken = req.header("x-rigo-token")

//     if (!rigoToken) {
//       return res.status(400).json({
//         error: "Rigo token is required. x-rigo-token header is missing",
//       })
//     }
//     const syllabus = await bucket.file(
//       `courses/${courseSlug}/.learn/initialSyllabus.json`
//     )
//     const [content] = await syllabus.download()
//     const syllabusJson: Syllabus = JSON.parse(content.toString())

//     const exercise = syllabusJson.lessons[parseInt(position)]

//     // previous exercise
//     let previousReadme = ""
//     const previousExercise = syllabusJson.lessons[parseInt(position) - 1]
//     if (previousExercise) {
//       // Get the readme of the previous exercise
//       const exSlug = slugify(
//         previousExercise.id + "-" + previousExercise.title
//       )
//       // llist the files un
//       const [files] = await bucket.getFiles({
//         prefix: `courses/${courseSlug}/exercises/${exSlug}/README`,
//       })
//       // select any README
//       const readmeFiles = files.map((f) => f.name)
//       const readmeFile = readmeFiles.find((f) => f.includes("README"))
//       if (readmeFile) {
//         const [content] = await bucket.file(readmeFile).download()
//         previousReadme = content.toString()
//       }
//     }

//     await startExerciseGeneration(
//       bucket,
//       rigoToken,
//       syllabusJson.lessons,
//       syllabusJson.courseInfo,
//       exercise,
//       `courses/${courseSlug}`,
//       courseSlug,
//       syllabusJson.courseInfo.purpose,
//       previousReadme
//     )
//   }
// )

/**
 * Whether continue-generating refused to start a job because the lesson is
 * still being generated.
 */
export const isLessonAlreadyGenerating = (error: unknown) =>
  axios.isAxiosError(error) && error.response?.status === 409;

export const continueGenerating = async (
  courseSlug: string,
  lessonId: string,
  feedback: string,
  mode: "next-three" | "continue-with-all",
  rigoToken: string
) => {
  const headers = {
    "x-rigo-token": rigoToken,
  };
  
  // Add random 6-digit number to feedback to avoid cache issues
  const randomCacheEvict = Math.floor(100000 + Math.random() * 900000);
  const feedbackWithCacheEvict = feedback + `-${randomCacheEvict}`;
  
  const response = await axios.post(
    `${
      LEARNPACK_LOCAL_URL
    }/actions/continue-generating/${courseSlug}/${lessonId}`,
    { lessonId, feedback: feedbackWithCacheEvict, mode },
    { headers }
  );
  return response.data;
};

export const markLessonAsDone = async (
  courseSlug: string,
  lessonSlug: string,
  rigoToken: string
) => {
  const headers = {
    "x-rigo-token": rigoToken,
  };
  const response = await axios.put(
    `${
      LEARNPACK_LOCAL_URL
    }/courses/${courseSlug}/lessons/${lessonSlug}/status`,
    {},
    { headers }
  );
  return response.data;
};

export const generateCodeChallenge = async (
  codeChallenge: string,
  lessonContent: string,
  exercisePosition: number,
  rigoToken: string,
  courseSlug: string
) => {
  const headers = {
    "x-rigo-token": rigoToken,
    "Content-Type": "application/json",
  };

  const response = await axios.post(
    `${LEARNPACK_LOCAL_URL}/actions/generate-code-challenge`,
    {
      code_challenge: codeChallenge,
      lesson_content: lessonContent,
      exercise_position: exercisePosition,
      course_slug: courseSlug,
    },
    { headers }
  );
  return response.data;
};


export const generateImageLearnPack = async (
  courseSlug: string,
  image: { url: string; alt: string },
  rigoToken: string
) => {

  const headers = {
    "x-rigo-token": rigoToken,
  };
  const response = await axios.post(
    `${
      LEARNPACK_LOCAL_URL
    }/actions/generate-image/${courseSlug}`,
    { image },
    { headers }
  );
  return response.data;
};

export const createFile = async (exerciseSlug: string, filename: string, content: string = "") => {
  try {
    const courseSlug = getSlugFromPath();
    const response = await axios.put(
      `${
        LEARNPACK_LOCAL_URL
      }/exercise/${exerciseSlug}/file/${filename}?slug=${courseSlug}`,
      { content: content ?? "" },
      {
        headers: {
          "Content-Type": "application/json",
        },
      }
    );
    return response.data;
  } catch (error) {
    console.error("Error creating file:", describeError(error));
    throw error;
  }
};

export const deleteFile = async (exerciseSlug: string, filename: string) => {
  try {
    const courseSlug = getSlugFromPath();
    const response = await axios.delete(
      `${
        LEARNPACK_LOCAL_URL
      }/courses/${courseSlug}/exercises/${exerciseSlug}/file/${filename}`
    );
    return response.data;
  } catch (error) {
    console.error("Error deleting file:", describeError(error));
    throw error;
  }
};

export const renameFile = async (
  exerciseSlug: string,
  oldFilename: string,
  newFilename: string
) => {
  try {
    const courseSlug = getSlugFromPath();
    const response = await axios.put(
      `${
        LEARNPACK_LOCAL_URL
      }/courses/${courseSlug}/exercises/${exerciseSlug}/file/${oldFilename}/rename`,
      {
        oldFilename,
        newFilename,
      }
    );
    return response.data;
  } catch (error) {
    console.error("Error renaming file:", describeError(error));
    throw error;
  }
};

export const changeSlug = async (
  currentSlug: string,
  newSlug: string,
  rigoToken: string
) => {
  try {
    const headers = {
      "x-rigo-token": rigoToken,
    };
    const response = await axios.post(
      `${LEARNPACK_LOCAL_URL}/actions/change-slug`,
      { currentSlug, newSlug },
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error changing slug:", describeError(error));
    throw error;
  }
};

export const getGithubStatus = async (courseSlug: string) => {
  try {
    const response = await axios.get(
      `${LEARNPACK_LOCAL_URL}/actions/github/status?slug=${courseSlug}`
    );
    return response.data;
  } catch (error) {
    console.error("Error fetching GitHub status:", describeError(error));
    throw error;
  }
};

export const createGithubRepo = async (
  courseSlug: string,
  repoName: string,
  isPrivate: boolean,
  rigoToken: string,
  description?: string
) => {
  try {
    const headers = { "x-rigo-token": rigoToken };
    const body: Record<string, unknown> = { courseSlug, repoName, isPrivate };
    if (description !== undefined) body.description = description;
    const response = await axios.post(
      `${LEARNPACK_LOCAL_URL}/actions/github/create-repo`,
      body,
      { headers }
    );
    return response.data;
  } catch (error) {
    console.error("Error creating GitHub repo:", describeError(error));
    if (axios.isAxiosError(error)) {
      const data = error.response?.data as {
        message?: string;
        details?: {
          failedOperation?: string;
          failedPath?: string;
          repoCreated?: boolean;
          github?: { message?: string };
        };
      } | undefined;

      const backendMessage = data?.message;
      const failedOperation = data?.details?.failedOperation;
      const failedPath = data?.details?.failedPath;
      const repoCreated = data?.details?.repoCreated;
      const githubMessage = data?.details?.github?.message?.toLowerCase() || "";

      if (
        failedPath &&
        (githubMessage.includes("push protection") ||
          githubMessage.includes("secret"))
      ) {
        throw new Error(`Archivo bloqueado por push protection: ${failedPath}`);
      }

      if (repoCreated && failedOperation && failedOperation !== "create_repo") {
        throw new Error(
          backendMessage ||
            "Repo creado en GitHub, pero falló el commit inicial"
        );
      }

      if (backendMessage) {
        throw new Error(backendMessage);
      }
    }

    throw error;
  }
};

export const checkGithubChanges = async (courseSlug: string) => {
  try {
    const response = await axios.get(
      `${LEARNPACK_LOCAL_URL}/actions/github/check-changes?slug=${courseSlug}`
    );
    return response.data;
  } catch (error) {
    console.error("Error checking GitHub changes:", describeError(error));
    throw error;
  }
};

export const pullFromGithub = async (
  courseSlug: string,
  targetSHA: string,
  lessons?: string[]
) => {
  try {
    const body: Record<string, unknown> = { courseSlug, targetSHA };
    if (lessons !== undefined && Array.isArray(lessons)) body.lessons = lessons;
    const response = await axios.post(
      `${LEARNPACK_LOCAL_URL}/actions/github/pull`,
      body
    );
    return response.data;
  } catch (error) {
    console.error("Error pulling from GitHub:", describeError(error));
    throw error;
  }
};

export const pushToGithub = async (courseSlug: string) => {
  try {
    const response = await axios.post(
      `${LEARNPACK_LOCAL_URL}/actions/github/push`,
      { courseSlug }
    );
    return response.data;
  } catch (error) {
    console.error("Error pushing to GitHub:", describeError(error));
    throw error;
  }
};
