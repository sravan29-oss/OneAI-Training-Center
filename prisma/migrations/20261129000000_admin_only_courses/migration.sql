ALTER TABLE "Course"
  ADD COLUMN IF NOT EXISTS "publicVisible" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "isSystemSeed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "createdById" TEXT,
  ALTER COLUMN "published" SET DEFAULT false;

CREATE INDEX IF NOT EXISTS "Course_createdById_idx" ON "Course"("createdById");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Course_createdById_fkey') THEN
    ALTER TABLE "Course"
      ADD CONSTRAINT "Course_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Backfill creator attribution from audit logs for manually created courses
UPDATE "Course" c
SET "createdById" = a."actorId"
FROM (
  SELECT DISTINCT ON (target) target, "actorId"
  FROM "AuditLog"
  WHERE action = 'course.create'
  ORDER BY target, "createdAt" ASC
) a
WHERE c.id = a.target AND c."createdById" IS NULL;

-- Safely archive and hide the historical seeded demo course without deleting student progress, enrollments, or attempts
UPDATE "Course"
SET "isSystemSeed" = true,
    "published" = false,
    "archived" = true,
    "publicVisible" = false
WHERE "slug" = 'complete-ai-training';

-- Attribute any remaining non-seeded existing courses to the earliest administrator account if audit log lacked a record
UPDATE "Course"
SET "createdById" = (SELECT id FROM "User" WHERE "roleName" = 'ADMIN' ORDER BY "createdAt" ASC LIMIT 1)
WHERE "isSystemSeed" = false AND "createdById" IS NULL;
