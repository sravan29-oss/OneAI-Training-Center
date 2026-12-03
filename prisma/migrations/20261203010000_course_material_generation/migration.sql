ALTER TABLE "CourseResource"
  ADD COLUMN "learningDay" INTEGER,
  ADD COLUMN "learningModuleId" TEXT,
  ADD COLUMN "contentDigest" TEXT,
  ADD COLUMN "pageCount" INTEGER;

CREATE INDEX "CourseResource_courseId_learningDay_idx" ON "CourseResource"("courseId", "learningDay");
CREATE INDEX "CourseResource_learningModuleId_idx" ON "CourseResource"("learningModuleId");
ALTER TABLE "CourseResource" ADD CONSTRAINT "CourseResource_learningModuleId_fkey"
  FOREIGN KEY ("learningModuleId") REFERENCES "CourseModule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ContentProcessingJob"
  ADD COLUMN "generationResult" JSONB,
  ADD COLUMN "sourceProgress" JSONB NOT NULL DEFAULT '[]';
