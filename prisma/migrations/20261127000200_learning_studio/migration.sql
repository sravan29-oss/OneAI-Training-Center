-- AlterTable
ALTER TABLE "Course" ADD COLUMN     "archived" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "category" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "enrollmentOpen" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "languages" TEXT NOT NULL DEFAULT 'English, Telugu',
ADD COLUMN     "level" TEXT NOT NULL DEFAULT 'Beginner',
ADD COLUMN     "objectives" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "strictDays" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "thumbnail" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Lesson" ADD COLUMN     "draft" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "draftState" TEXT NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "live" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "managed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "visible" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "LessonVersion" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "sections" JSONB NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeachingFile" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "extracted" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeachingFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningWorkspace" (
    "studentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "completed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "seconds" JSONB NOT NULL DEFAULT '{}',
    "note" TEXT NOT NULL DEFAULT '',
    "lastSection" TEXT NOT NULL DEFAULT '',
    "visitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LearningWorkspace_pkey" PRIMARY KEY ("studentId","lessonId")
);

-- CreateTable
CREATE TABLE "TutorThread" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TutorThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TutorMessage" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TutorMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FacultyDoubt" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "reply" TEXT,
    "answeredBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacultyDoubt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LessonVersion_lessonId_createdAt_idx" ON "LessonVersion"("lessonId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TeachingFile_objectKey_key" ON "TeachingFile"("objectKey");

-- CreateIndex
CREATE INDEX "TeachingFile_lessonId_idx" ON "TeachingFile"("lessonId");

-- CreateIndex
CREATE INDEX "LearningWorkspace_studentId_visitedAt_idx" ON "LearningWorkspace"("studentId", "visitedAt");

-- CreateIndex
CREATE INDEX "TutorThread_studentId_lessonId_idx" ON "TutorThread"("studentId", "lessonId");

-- CreateIndex
CREATE INDEX "TutorMessage_threadId_createdAt_idx" ON "TutorMessage"("threadId", "createdAt");

-- CreateIndex
CREATE INDEX "FacultyDoubt_lessonId_studentId_idx" ON "FacultyDoubt"("lessonId", "studentId");

-- AddForeignKey
ALTER TABLE "LessonVersion" ADD CONSTRAINT "LessonVersion_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeachingFile" ADD CONSTRAINT "TeachingFile_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningWorkspace" ADD CONSTRAINT "LearningWorkspace_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningWorkspace" ADD CONSTRAINT "LearningWorkspace_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TutorThread" ADD CONSTRAINT "TutorThread_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TutorThread" ADD CONSTRAINT "TutorThread_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TutorMessage" ADD CONSTRAINT "TutorMessage_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "TutorThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacultyDoubt" ADD CONSTRAINT "FacultyDoubt_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacultyDoubt" ADD CONSTRAINT "FacultyDoubt_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
UPDATE "Lesson" SET "visible" = true WHERE jsonb_typeof("content"->'theoryEn') = 'array' AND jsonb_array_length("content"->'theoryEn') > 0 AND length("content"->>'introduction') > 0;
