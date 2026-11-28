ALTER TABLE "Assignment" ADD COLUMN "instructionsTe" TEXT;
ALTER TABLE "Quiz" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Question" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Question" ADD COLUMN "difficulty" TEXT NOT NULL DEFAULT 'FOUNDATION';
ALTER TABLE "QuizAttempt" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;

DROP INDEX "Question_quizId_position_key";
CREATE UNIQUE INDEX "Question_quizId_revision_position_key" ON "Question"("quizId", "revision", "position");
