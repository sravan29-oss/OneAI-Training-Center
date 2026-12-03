ALTER TABLE "Course" ADD COLUMN "dayLearningPolicy" JSONB;
ALTER TABLE "Lesson" ADD COLUMN "dayLearningMaterial" JSONB;
ALTER TABLE "TeachingFile" ADD COLUMN "contentDigest" TEXT, ADD COLUMN "pageCount" INTEGER;
ALTER TABLE "Quiz" ADD COLUMN "preparedLesson" JSONB, ADD COLUMN "sourceManifest" JSONB;

CREATE TABLE "DayLearningRecord" (
    "studentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "attemptsResetAt" TIMESTAMP(3),
    CONSTRAINT "DayLearningRecord_pkey" PRIMARY KEY ("studentId", "lessonId"),
    CONSTRAINT "DayLearningRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DayLearningRecord_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DayLearningRecord_lessonId_idx" ON "DayLearningRecord"("lessonId");
