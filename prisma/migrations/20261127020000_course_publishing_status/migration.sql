ALTER TABLE "Course" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'DRAFT';

UPDATE "Course"
SET "status" = CASE
  WHEN "archived" = true THEN 'ARCHIVED'
  WHEN "published" = true THEN 'PUBLISHED'
  ELSE 'DRAFT'
END;
