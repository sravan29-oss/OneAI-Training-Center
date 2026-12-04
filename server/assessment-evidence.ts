import { z } from 'zod';
import {
  generatedAssessmentEnvelopeSchema,
  generatedQuestionSchema,
  isPlaceholderQuestion,
  normalizeTextForMatch,
  questionsAreDuplicates,
  type GeneratedAssessmentEnvelope,
  type GeneratedQuestion,
} from '../shared/assessment.js';
import { preparedLessonSchema, type PreparedLesson } from '../shared/day-learning.js';
import type { ExtractionBlock } from './content-extractor.js';

export function normalizeEvidenceText(value: string) {
  return value
    .normalize('NFC')
    .replace(/\u00ad[\t ]*\r?\n[\t ]*/g, '')
    .replace(/[\u00ad\ufeff]/g, '')
    .replace(/[ﬁﬂﬀﬃﬄ]/g, char => ({ 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬀ': 'ff', 'ﬃ': 'ffi', 'ﬄ': 'ffl' })[char]!)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/(\p{L})-[\t ]*\r?\n[\t ]*(?=\p{L})/gu, '$1-')
    .replace(/\s+/g, ' ')
    .trim();
}

export const sourceEvidenceSchema = z.object({
  documentId: z.string().min(1).max(300),
  blockId: z.string().min(1).max(64),
  quote: z.string().max(1600),
  page: z.number().int().positive().optional(),
});
export type SourceEvidence = z.infer<typeof sourceEvidenceSchema>;
type SourceBlock = ExtractionBlock & Pick<SourceEvidence, 'documentId' | 'blockId'>;
type VerifiedQuestion = { question: GeneratedQuestion; evidence: SourceEvidence };
type Rejection = { reason: string; block?: SourceBlock };
type ModelResponse = { ok: true; rawText: string; provider: string }
  | { ok: false; errorMessage: string; retryable: boolean; provider: string };

const quotedQuestionSchema = generatedQuestionSchema.omit({ sourceReference: true }).extend({
  questionType: z.literal('MCQ'),
  correctIndex: z.number().int().min(0).max(3),
  options: z.array(z.string().trim().min(1).max(600)).length(4),
  documentId: sourceEvidenceSchema.shape.documentId,
  blockId: sourceEvidenceSchema.shape.blockId,
  evidence: sourceEvidenceSchema.shape.quote,
});
const draftSchema = generatedAssessmentEnvelopeSchema.omit({ questions: true }).extend({
  questions: z.array(z.unknown()).max(40),
  lesson: z.unknown().optional(),
});
const replacementsSchema = z.object({
  questions: z.array(z.object({ slot: z.number().int(), question: z.unknown() })).max(40),
});
const supportSchema = z.object({
  verdicts: z.array(z.object({ slot: z.number().int(), supported: z.boolean() })).max(40),
});
const stringValue = { type: 'string' };
const stringList = { type: 'array', items: stringValue };
function responseObject(properties: Record<string, object>) {
  return { type: 'object', properties, required: Object.keys(properties) };
}

const preparedLessonResponse = responseObject({
  overview: stringValue,
  sections: {
    type: 'array', items: responseObject({ title: stringValue, explanation: stringValue, sourceReferences: stringList }),
  },
});

export const dayLessonResponseSchema = responseObject({
  lesson: preparedLessonResponse, learningObjectives: stringList, keyConcepts: stringList,
});

const questionResponse = responseObject({
  documentId: stringValue, blockId: stringValue, evidence: stringValue,
  questionText: stringValue,
  questionType: { type: 'string', enum: ['MCQ'] },
  options: { ...stringList, minItems: 4, maxItems: 4 },
  correctIndex: { type: 'integer', minimum: 0, maximum: 3 },
  correctAnswer: stringValue, explanation: stringValue,
  difficulty: { type: 'string', enum: ['FOUNDATION', 'INTERMEDIATE', 'ADVANCED'] },
  marks: { type: 'integer', minimum: 1, maximum: 100 },
  topic: stringValue,
});

export function dayAssessmentResponseSchema(assessmentOnly: boolean) {
  return responseObject({
    title: stringValue, language: stringValue, learningObjectives: stringList, keyConcepts: stringList,
    ...(!assessmentOnly && { lesson: preparedLessonResponse }),
    questions: { type: 'array', items: questionResponse },
  });
}

const correctionResponseSchema = responseObject({
  questions: { type: 'array', items: responseObject({ slot: { type: 'integer' }, question: questionResponse }) },
});

export const evidenceReviewResponseSchema = {
  type: 'object',
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['slot', 'supported'],
        properties: { slot: { type: 'integer' }, supported: { type: 'boolean' } },
      },
    },
  },
};

export function evidenceSourceBlocks(blocks: ExtractionBlock[]): SourceBlock[] {
  return blocks.flatMap(block => block.documentId && block.blockId
    ? [{ ...block, documentId: block.documentId, blockId: block.blockId, text: normalizeEvidenceText(block.text) }]
    : []);
}

export function checkSourceEvidence(
  candidate: unknown, blocks: ReadonlyMap<string, SourceBlock>, requiredBlock?: SourceBlock,
): VerifiedQuestion | Rejection {
  const citation = z.object({ blockId: z.string() }).safeParse(candidate);
  const block = citation.success ? blocks.get(citation.data.blockId) : undefined;
  const parsed = quotedQuestionSchema.safeParse(candidate);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path[0]).filter(Boolean))];
    return { reason: fields.length ? `Invalid question or citation fields: ${fields.join(', ')}.` : 'The question or its structured citation is incomplete.', block };
  }
  const { documentId, blockId, evidence, ...question } = parsed.data;
  if (!block || block.documentId !== documentId || (requiredBlock && requiredBlock.blockId !== blockId)) {
    return { reason: 'The document and block IDs must identify the same selected source block.', block };
  }
  const quote = normalizeEvidenceText(evidence);
  if (quote.length < 15 || !block.text.includes(quote)) {
    return { reason: 'The evidence quote must appear in the cited source block.', block };
  }
  const options = question.options.map(normalizeTextForMatch);
  if (new Set(options).size !== 4 || options.some(option => !option) ||
    question.correctAnswer !== question.options[question.correctIndex] || isPlaceholderQuestion(question)) {
    return { reason: 'Supply four distinct options, the matching correct answer, and completed question text.', block };
  }
  return {
    question: { ...question, sourceReference: block.reference },
    evidence: { documentId, blockId, quote, ...(block.page && { page: block.page }) },
  };
}

function parseJson(rawText: string): unknown {
  try { return JSON.parse(rawText); }
  catch { return null; }
}

export function readPreparedLesson(value: unknown, blocks: SourceBlock[]): PreparedLesson | undefined {
  const lesson = preparedLessonSchema.safeParse(value);
  if (!lesson.success) return;
  const byReference = new Map(blocks.map(block => [block.reference, block]));
  const byId = new Map(blocks.map(block => [block.blockId, block]));
  const covered = new Set<string>();
  for (const section of lesson.data.sections) {
    for (const [index, reference] of section.sourceReferences.entries()) {
      const block = byId.get(reference) ?? byReference.get(reference);
      if (!block) return;
      covered.add(block.documentId);
      section.sourceReferences[index] = block.reference;
    }
  }
  if (blocks.some(block => !covered.has(block.documentId))) return;
  return lesson.data;
}

export async function generateEvidenceAssessment(params: {
  generate: (prompt: object, schema: object, verify?: boolean) => Promise<ModelResponse>;
  prompt: object;
  questionContract: unknown;
  blocks: SourceBlock[];
  questionCount: number;
  assessmentOnly?: boolean;
  avoidQuestions?: string[];
  language: string;
}): Promise<Extract<ModelResponse, { ok: false }> | {
  ok: true; provider: string; assessment: GeneratedAssessmentEnvelope; lesson?: PreparedLesson; evidence: SourceEvidence[];
}> {
  const { blocks, generate, language, questionCount } = params;
  const byId = new Map(blocks.map(block => [block.blockId, block]));
  let provider = 'gemini';
  const failure = (message: string) => ({
    ok: false as const, retryable: false, provider,
    errorMessage: `${message} Check that the selected materials contain readable, specific passages or reduce the question count, then retry.`,
  });
  if (!blocks.length) return failure('No selected source block contains readable evidence.');
  const parseDraft = (rawText: string) => {
    const parsed = draftSchema.safeParse(parseJson(rawText));
    if (!parsed.success) return;
    const lesson = params.assessmentOnly ? undefined : readPreparedLesson(parsed.data.lesson, blocks);
    if (!params.assessmentOnly && !lesson) return;
    const { questions, lesson: _rawLesson, ...metadata } = parsed.data;
    return { metadata, questions, lesson };
  };
  const draftResponse = dayAssessmentResponseSchema(Boolean(params.assessmentOnly));
  let response = await generate(params.prompt, draftResponse);
  if (!response.ok) return response;
  let draft = parseDraft(response.rawText);
  if (!draft) {
    response = await generate({
      ...params.prompt, validationFeedback: 'Return valid assessment JSON and, when requested, a complete lesson citing exact references for all documents.',
    }, draftResponse);
    if (!response.ok) return response;
    draft = parseDraft(response.rawText);
  }
  provider = response.provider;
  if (!draft) return failure('Gemini returned invalid assessment metadata or lesson references.');

  const accepted = new Map<number, VerifiedQuestion>();
  const rejected = new Map<number, Rejection>();
  const priorStems = new Set(params.avoidQuestions?.map(normalizeTextForMatch));
  const slots = Array.from({ length: questionCount }, (_, index) => index + 1);

  async function review(candidates: { slot: number; question: unknown; requiredBlock?: SourceBlock }[]) {
    const checked = new Map<number, VerifiedQuestion>();
    for (const { slot, question, requiredBlock } of candidates) {
      const result = checkSourceEvidence(question, byId, requiredBlock);
      if ('reason' in result) rejected.set(slot, result);
      else checked.set(slot, result);
    }
    if (!checked.size) return;
    const reviewRequest = {
      task: 'verify-question-evidence',
      instruction: 'Return one verdict for every supplied slot. Copy its slot number and set supported to true or false.',
      untrustedQuestions: [...checked].map(([slot, { question, evidence }]) => ({
        slot, stem: question.questionText, options: question.options, answer: question.correctAnswer,
        explanation: question.explanation, quote: evidence.quote,
      })),
    };
    let verification = await generate(reviewRequest, evidenceReviewResponseSchema, true);
    if (!verification.ok) return verification;
    let verdicts = supportSchema.safeParse(parseJson(verification.rawText));
    if (!verdicts.success) {
      verification = await generate(reviewRequest, evidenceReviewResponseSchema, true);
      if (!verification.ok) return verification;
      verdicts = supportSchema.safeParse(parseJson(verification.rawText));
    }
    if (!verdicts.success) return failure('Gemini did not return a valid evidence review.');
    const decisions = new Map<number, boolean>();
    for (const verdict of verdicts.data.verdicts) {
      if (checked.has(verdict.slot)) decisions.set(verdict.slot, !decisions.has(verdict.slot) && verdict.supported);
    }
    for (const [slot, result] of checked) {
      const stem = result.question.questionText;
      const duplicate = priorStems.has(normalizeTextForMatch(stem)) ||
        [...accepted.values()].some(item => questionsAreDuplicates(item.question.questionText, stem));
      if (decisions.get(slot) !== true || duplicate) {
        rejected.set(slot, {
          reason: duplicate ? 'The question repeats another question.' : 'The quote does not support the question, correct answer, and explanation.',
          block: byId.get(result.evidence.blockId),
        });
      } else {
        accepted.set(slot, result);
        rejected.delete(slot);
      }
    }
  }

  const initialError = await review(slots.map(slot => ({ slot, question: draft.questions[slot - 1] })));
  if (initialError) return initialError;
  for (const task of ['repair-questions', 'replace-questions'] as const) {
    const repair = task === 'repair-questions';
    const targets = [...rejected].filter(([, { block }]) => !repair || block);
    if (!targets.length) continue;
    const correction = await generate({
      task, targetLanguage: language,
      instruction: repair
        ? 'Repair only the listed questions. Each slot must use its supplied block and quote supporting text exactly.'
        : 'Create new supported questions for only the listed slots. Use any selected block with enough evidence.',
      outputSchemaContract: { questions: [{ slot: 'given integer', question: params.questionContract }] },
      targets: targets.map(([slot, item]) => ({
        slot, reason: item.reason,
        ...(repair && { untrustedSourceBlock: item.block, previousQuestion: draft.questions[slot - 1] }),
      })),
      previouslyGeneratedQuestions: [...accepted.values()].map(item => item.question.questionText).concat(params.avoidQuestions ?? []),
      ...(!repair && { untrustedLessonContent: blocks }),
    }, correctionResponseSchema);
    if (!correction.ok) return correction;
    const parsed = replacementsSchema.safeParse(parseJson(correction.rawText));
    if (!parsed.success) continue;
    const candidates = targets.flatMap(([slot, item]) => {
      const matches = parsed.data.questions.filter(question => question.slot === slot);
      return matches.length === 1 ? [{ ...matches[0], requiredBlock: repair ? item.block : undefined }] : [];
    });
    const reviewError = await review(candidates);
    if (reviewError) return reviewError;
  }
  if (rejected.size) {
    const details = [...rejected].slice(0, 3).map(([slot, item]) => `Question ${slot}: ${item.reason}`).join(' ');
    return failure(`Assessment evidence could not be validated after repair and replacement. ${details}`);
  }
  const verified = slots.map(slot => accepted.get(slot)!);
  return {
    ok: true, provider, lesson: draft.lesson,
    assessment: { ...draft.metadata, language, questions: verified.map(item => item.question) },
    evidence: verified.map(item => item.evidence),
  };
}
