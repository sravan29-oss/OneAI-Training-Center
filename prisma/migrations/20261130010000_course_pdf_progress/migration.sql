ALTER TABLE "Course" ADD COLUMN "prerequisiteCourseId" TEXT;
ALTER TABLE "Course" ADD CONSTRAINT "Course_prerequisiteCourseId_fkey"
  FOREIGN KEY ("prerequisiteCourseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Enrollment" ADD COLUMN "readingCompletedAt" TIMESTAMP(3);
ALTER TABLE "CourseResource" ADD COLUMN "extractedText" TEXT NOT NULL DEFAULT '';

CREATE TABLE "CourseResourceCompletion" (
  "resourceId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CourseResourceCompletion_pkey" PRIMARY KEY ("resourceId", "studentId"),
  CONSTRAINT "CourseResourceCompletion_resourceId_fkey"
    FOREIGN KEY ("resourceId") REFERENCES "CourseResource"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CourseResourceCompletion_studentId_fkey"
    FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "CourseResourceCompletion_studentId_idx" ON "CourseResourceCompletion"("studentId");
