-- AlterTable Quiz (Assessment)
ALTER TABLE "Quiz"
ADD COLUMN "courseId" TEXT,
ADD COLUMN "moduleId" TEXT,
ADD COLUMN "generationSource" TEXT NOT NULL DEFAULT 'MANUAL',
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'READY',
ADD COLUMN "totalMarks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "isPublished" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "versionGroupId" TEXT,
ADD COLUMN "archivedAt" TIMESTAMP(3),
ADD COLUMN "sourceHash" TEXT NOT NULL DEFAULT '',
ADD COLUMN "sourceContentId" TEXT,
ADD COLUMN "language" TEXT NOT NULL DEFAULT 'English',
ADD COLUMN "aiModel" TEXT NOT NULL DEFAULT '',
ADD COLUMN "generationNotes" TEXT NOT NULL DEFAULT '',
ADD COLUMN "learningObjectives" JSONB NOT NULL DEFAULT '[]'::jsonb,
ADD COLUMN "keyConcepts" JSONB NOT NULL DEFAULT '[]'::jsonb,
ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "Quiz" AS q
SET "moduleId" = l."moduleId",
    "courseId" = m."courseId",
    "versionGroupId" = COALESCE(q."versionGroupId", q."id")
FROM "Lesson" AS l
JOIN "CourseModule" AS m ON m."id" = l."moduleId"
WHERE q."lessonId" = l."id";

ALTER TABLE "Quiz"
ADD CONSTRAINT "Quiz_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "Quiz_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "CourseModule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Quiz_courseId_isPublished_status_idx" ON "Quiz"("courseId", "isPublished", "status");
CREATE INDEX "Quiz_lessonId_isPublished_archivedAt_idx" ON "Quiz"("lessonId", "isPublished", "archivedAt");
CREATE INDEX "Quiz_versionGroupId_idx" ON "Quiz"("versionGroupId");

-- AlterTable Question (AssessmentQuestion)
ALTER TABLE "Question"
ADD COLUMN "questionType" TEXT NOT NULL DEFAULT 'MCQ',
ADD COLUMN "marks" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "topic" TEXT NOT NULL DEFAULT '',
ADD COLUMN "sourceReference" TEXT NOT NULL DEFAULT '',
ADD COLUMN "correctAnswerText" TEXT NOT NULL DEFAULT '',
ADD COLUMN "rubric" TEXT NOT NULL DEFAULT '',
ADD COLUMN "codingSpec" JSONB,
ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "Quiz" AS q
SET "totalMarks" = COALESCE((
  SELECT SUM(qq."marks") FROM "Question" AS qq WHERE qq."quizId" = q."id" AND qq."revision" = q."revision"
), 0);

-- AlterTable QuizAttempt
ALTER TABLE "QuizAttempt"
ADD COLUMN "earnedMarks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "totalMarks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "gradingStatus" TEXT NOT NULL DEFAULT 'AUTO_GRADED',
ADD COLUMN "draftAnswers" JSONB NOT NULL DEFAULT '{}'::jsonb,
ADD COLUMN "evaluatedAt" TIMESTAMP(3);

CREATE INDEX "QuizAttempt_quizId_gradingStatus_idx" ON "QuizAttempt"("quizId", "gradingStatus");

-- AlterTable QuizAnswer
ALTER TABLE "QuizAnswer"
ALTER COLUMN "optionId" DROP NOT NULL,
ADD COLUMN "textAnswer" TEXT NOT NULL DEFAULT '',
ADD COLUMN "isCorrect" BOOLEAN,
ADD COLUMN "marksAwarded" INTEGER,
ADD COLUMN "feedback" TEXT NOT NULL DEFAULT '',
ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable ContentProcessingJob
CREATE TABLE "ContentProcessingJob" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "contentId" TEXT,
    "sourceKind" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL DEFAULT '',
    "sourceHash" TEXT NOT NULL,
    "assessmentId" TEXT,
    "triggeredById" TEXT,
    "forceRegenerate" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "stageMessage" TEXT NOT NULL DEFAULT '',
    "errorMessage" TEXT,
    "limitations" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "configSnapshot" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "maxRetries" INTEGER NOT NULL DEFAULT 3,
    "nextRetryAt" TIMESTAMP(3),
    "lockedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContentProcessingJob_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ContentProcessingJob_lessonId_createdAt_idx" ON "ContentProcessingJob"("lessonId", "createdAt");
CREATE INDEX "ContentProcessingJob_status_nextRetryAt_lockedAt_idx" ON "ContentProcessingJob"("status", "nextRetryAt", "lockedAt");
CREATE INDEX "ContentProcessingJob_contentId_idx" ON "ContentProcessingJob"("contentId");
CREATE INDEX "ContentProcessingJob_lessonId_sourceHash_idx" ON "ContentProcessingJob"("lessonId", "sourceHash");

ALTER TABLE "ContentProcessingJob"
ADD CONSTRAINT "ContentProcessingJob_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "ContentProcessingJob_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "CourseModule"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "ContentProcessingJob_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "ContentProcessingJob_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Quiz"("id") ON DELETE SET NULL ON UPDATE CASCADE,
ADD CONSTRAINT "ContentProcessingJob_triggeredById_fkey" FOREIGN KEY ("triggeredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
