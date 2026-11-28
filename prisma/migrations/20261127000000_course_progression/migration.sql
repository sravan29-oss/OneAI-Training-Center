CREATE TYPE "CourseReleaseMode" AS ENUM ('OPEN', 'SEQUENTIAL', 'DATE_BASED');

ALTER TABLE "Course" ADD COLUMN "releaseMode" "CourseReleaseMode" NOT NULL DEFAULT 'OPEN';
ALTER TABLE "Enrollment" ADD COLUMN "startAt" TIMESTAMP(3);

CREATE TABLE "EnrollmentModuleOverride" (
    "enrollmentId" TEXT NOT NULL REFERENCES "Enrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "moduleId" TEXT NOT NULL REFERENCES "CourseModule"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EnrollmentModuleOverride_pkey" PRIMARY KEY ("enrollmentId", "moduleId")
);

CREATE INDEX "EnrollmentModuleOverride_moduleId_idx" ON "EnrollmentModuleOverride"("moduleId");
