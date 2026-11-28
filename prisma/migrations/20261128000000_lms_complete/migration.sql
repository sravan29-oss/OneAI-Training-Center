-- AlterTable Course
ALTER TABLE "Course"
ADD COLUMN "completionNotes" TEXT NOT NULL DEFAULT '',
ADD COLUMN "minAttendancePercent" INTEGER,
ADD COLUMN "requireAllAssignments" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "requireAllLessons" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "requireRequiredQuizzes" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "thumbnailFileKey" TEXT;

-- AlterTable Lesson
ALTER TABLE "Lesson"
ADD COLUMN "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "publishedAt" TIMESTAMP(3),
ADD COLUMN "requiresApproval" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable AssignmentSubmission
ALTER TABLE "AssignmentSubmission"
ADD COLUMN "fileObjectKey" TEXT;

-- AlterTable TeachingFile
ALTER TABLE "TeachingFile"
ADD COLUMN "description" TEXT NOT NULL DEFAULT '',
ADD COLUMN "downloadable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "language" TEXT NOT NULL DEFAULT 'Both',
ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "published" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "title" TEXT NOT NULL DEFAULT '',
ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "uploadedById" TEXT;

UPDATE "TeachingFile" SET "title" = "name" WHERE "title" = '';

-- AlterTable TutorThread
ALTER TABLE "TutorThread"
ADD COLUMN "courseId" TEXT,
ADD COLUMN "language" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN "sectionKey" TEXT NOT NULL DEFAULT '',
ADD COLUMN "title" TEXT NOT NULL DEFAULT 'Study session',
ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "lessonId" DROP NOT NULL;

-- AlterTable TutorMessage
ALTER TABLE "TutorMessage"
ADD COLUMN "citations" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN "language" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'local';

-- AlterTable FacultyDoubt
ALTER TABLE "FacultyDoubt"
ADD COLUMN "courseId" TEXT,
ADD COLUMN "sectionKey" TEXT NOT NULL DEFAULT '',
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'OPEN',
ADD COLUMN "title" TEXT NOT NULL DEFAULT '',
ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "FacultyDoubt" SET "status" = 'ANSWERED' WHERE "reply" IS NOT NULL;

-- CreateTable CourseResource
CREATE TABLE "CourseResource" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "lessonId" TEXT,
    "teachingFileId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT 'Both',
    "kind" TEXT NOT NULL DEFAULT 'DOCUMENT',
    "url" TEXT NOT NULL DEFAULT '',
    "published" BOOLEAN NOT NULL DEFAULT true,
    "downloadable" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourseResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable LessonSection
CREATE TABLE "LessonSection" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "enContent" TEXT NOT NULL DEFAULT '',
    "teContent" TEXT NOT NULL DEFAULT '',
    "required" BOOLEAN NOT NULL DEFAULT true,
    "url" TEXT NOT NULL DEFAULT '',
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "minMarks" INTEGER NOT NULL DEFAULT 0,
    "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable VideoLecture
CREATE TABLE "VideoLecture" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "sourceType" TEXT NOT NULL,
    "url" TEXT NOT NULL DEFAULT '',
    "embedUrl" TEXT NOT NULL DEFAULT '',
    "teachingFileId" TEXT,
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "published" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoLecture_pkey" PRIMARY KEY ("id")
);

-- CreateTable ContentApproval
CREATE TABLE "ContentApproval" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "versionId" TEXT,
    "actorId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContentApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable SectionProgress
CREATE TABLE "SectionProgress" (
    "studentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SectionProgress_pkey" PRIMARY KEY ("studentId","lessonId","sectionKey")
);

-- CreateTable VideoProgress
CREATE TABLE "VideoProgress" (
    "studentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "watchedSeconds" INTEGER NOT NULL DEFAULT 0,
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "maxPositionSeconds" INTEGER NOT NULL DEFAULT 0,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "confirmedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoProgress_pkey" PRIMARY KEY ("studentId","lessonId","sectionKey")
);

-- CreateTable ResourceAccess
CREATE TABLE "ResourceAccess" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teachingFileId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "accessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResourceAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable LessonPrerequisite
CREATE TABLE "LessonPrerequisite" (
    "id" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "prerequisiteLessonId" TEXT NOT NULL,
    "requireCompletion" BOOLEAN NOT NULL DEFAULT true,
    "minQuizScore" INTEGER,
    "requireAssignmentApproval" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "LessonPrerequisite_pkey" PRIMARY KEY ("id")
);

-- CreateTable EnrollmentLessonOverride
CREATE TABLE "EnrollmentLessonOverride" (
    "enrollmentId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "unlockedById" TEXT,
    "reason" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnrollmentLessonOverride_pkey" PRIMARY KEY ("enrollmentId","lessonId")
);

-- CreateTable FacultyDoubtReply
CREATE TABLE "FacultyDoubtReply" (
    "id" TEXT NOT NULL,
    "doubtId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacultyDoubtReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TeachingFile_lessonId_position_idx" ON "TeachingFile"("lessonId", "position");
CREATE INDEX "CourseResource_courseId_position_idx" ON "CourseResource"("courseId", "position");
CREATE INDEX "CourseResource_lessonId_position_idx" ON "CourseResource"("lessonId", "position");
CREATE UNIQUE INDEX "LessonSection_lessonId_sectionKey_isPublished_key" ON "LessonSection"("lessonId", "sectionKey", "isPublished");
CREATE INDEX "LessonSection_lessonId_isPublished_position_idx" ON "LessonSection"("lessonId", "isPublished", "position");
CREATE INDEX "VideoLecture_lessonId_position_idx" ON "VideoLecture"("lessonId", "position");
CREATE INDEX "ContentApproval_lessonId_createdAt_idx" ON "ContentApproval"("lessonId", "createdAt");
CREATE INDEX "SectionProgress_lessonId_studentId_idx" ON "SectionProgress"("lessonId", "studentId");
CREATE INDEX "VideoProgress_lessonId_studentId_idx" ON "VideoProgress"("lessonId", "studentId");
CREATE INDEX "ResourceAccess_teachingFileId_accessedAt_idx" ON "ResourceAccess"("teachingFileId", "accessedAt");
CREATE INDEX "ResourceAccess_userId_accessedAt_idx" ON "ResourceAccess"("userId", "accessedAt");
CREATE UNIQUE INDEX "LessonPrerequisite_lessonId_prerequisiteLessonId_key" ON "LessonPrerequisite"("lessonId", "prerequisiteLessonId");
CREATE INDEX "LessonPrerequisite_prerequisiteLessonId_idx" ON "LessonPrerequisite"("prerequisiteLessonId");
CREATE INDEX "EnrollmentLessonOverride_lessonId_idx" ON "EnrollmentLessonOverride"("lessonId");
CREATE INDEX "TutorThread_studentId_courseId_idx" ON "TutorThread"("studentId", "courseId");
CREATE INDEX "TutorThread_studentId_updatedAt_idx" ON "TutorThread"("studentId", "updatedAt");
CREATE INDEX "FacultyDoubt_courseId_status_idx" ON "FacultyDoubt"("courseId", "status");
CREATE INDEX "FacultyDoubtReply_doubtId_createdAt_idx" ON "FacultyDoubtReply"("doubtId", "createdAt");

-- AddForeignKey
ALTER TABLE "TeachingFile" ADD CONSTRAINT "TeachingFile_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CourseResource" ADD CONSTRAINT "CourseResource_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseResource" ADD CONSTRAINT "CourseResource_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseResource" ADD CONSTRAINT "CourseResource_teachingFileId_fkey" FOREIGN KEY ("teachingFileId") REFERENCES "TeachingFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "LessonSection" ADD CONSTRAINT "LessonSection_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VideoLecture" ADD CONSTRAINT "VideoLecture_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VideoLecture" ADD CONSTRAINT "VideoLecture_teachingFileId_fkey" FOREIGN KEY ("teachingFileId") REFERENCES "TeachingFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ContentApproval" ADD CONSTRAINT "ContentApproval_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContentApproval" ADD CONSTRAINT "ContentApproval_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SectionProgress" ADD CONSTRAINT "SectionProgress_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SectionProgress" ADD CONSTRAINT "SectionProgress_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VideoProgress" ADD CONSTRAINT "VideoProgress_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VideoProgress" ADD CONSTRAINT "VideoProgress_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ResourceAccess" ADD CONSTRAINT "ResourceAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ResourceAccess" ADD CONSTRAINT "ResourceAccess_teachingFileId_fkey" FOREIGN KEY ("teachingFileId") REFERENCES "TeachingFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LessonPrerequisite" ADD CONSTRAINT "LessonPrerequisite_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LessonPrerequisite" ADD CONSTRAINT "LessonPrerequisite_prerequisiteLessonId_fkey" FOREIGN KEY ("prerequisiteLessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EnrollmentLessonOverride" ADD CONSTRAINT "EnrollmentLessonOverride_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EnrollmentLessonOverride" ADD CONSTRAINT "EnrollmentLessonOverride_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EnrollmentLessonOverride" ADD CONSTRAINT "EnrollmentLessonOverride_unlockedById_fkey" FOREIGN KEY ("unlockedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TutorThread" ADD CONSTRAINT "TutorThread_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FacultyDoubt" ADD CONSTRAINT "FacultyDoubt_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FacultyDoubtReply" ADD CONSTRAINT "FacultyDoubtReply_doubtId_fkey" FOREIGN KEY ("doubtId") REFERENCES "FacultyDoubt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FacultyDoubtReply" ADD CONSTRAINT "FacultyDoubtReply_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
