CREATE TABLE "QuestionSourceEvidence" (
    "questionId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "blockId" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "page" INTEGER,
    CONSTRAINT "QuestionSourceEvidence_pkey" PRIMARY KEY ("questionId")
);

ALTER TABLE "QuestionSourceEvidence"
ADD CONSTRAINT "QuestionSourceEvidence_questionId_fkey"
FOREIGN KEY ("questionId") REFERENCES "Question"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DaySourceExtraction" (
    "lessonId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "blocks" JSONB NOT NULL,
    "hasCodeSignals" BOOLEAN NOT NULL,
    CONSTRAINT "DaySourceExtraction_pkey" PRIMARY KEY ("lessonId", "sourceId")
);

ALTER TABLE "DaySourceExtraction"
ADD CONSTRAINT "DaySourceExtraction_lessonId_fkey"
FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;
