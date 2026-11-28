CREATE TABLE "LessonReading" (
    "studentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "resourceKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "verificationMethod" TEXT,
    "pagesViewed" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "viewingSeconds" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "LessonReading_pkey" PRIMARY KEY ("studentId", "lessonId", "resourceKey"),
    CONSTRAINT "LessonReading_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LessonReading_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "LessonReading_lessonId_idx" ON "LessonReading"("lessonId");
