import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSourceEvidence, evidenceSourceBlocks, generateEvidenceAssessment } from '../server/assessment-evidence.js';

const blocks = evidenceSourceBlocks([
  {
    documentId: 'software-development', blockId: 'development-page-1', page: 1, reference: 'Software Development · Page 1',
    text: 'A smoke test checks whether the ﬁrst build’s main fea\u00ad\ntures work. Smoke testing precedes broader regression testing.',
  },
  {
    documentId: 'software-development', blockId: 'development-page-2', page: 2, reference: 'Software Development · Page 2',
    text: 'Regression testing re-runs previously passing tests after a code change. A release can use both smoke and regression testing.',
  },
  {
    documentId: 'release-checklist', blockId: 'checklist-page-1', page: 1, reference: 'Release Checklist · Page 1',
    text: 'The release checklist requires a verified data backup before deployment.',
  },
]);
const byId = new Map(blocks.map(block => [block.blockId, block]));

function mcq(questionText: string, answer: string, evidence: string, block = blocks[0]) {
  return {
    questionText, questionType: 'MCQ', options: [answer, 'A change in office hours', 'A new design color', 'A revised training schedule'],
    correctIndex: 0, correctAnswer: answer, explanation: evidence, difficulty: 'FOUNDATION', marks: 1, topic: 'Software Development',
    documentId: block.documentId, blockId: block.blockId, evidence,
  };
}

const smokeQuestion = mcq('What does a smoke test check on the first build?', 'Whether its main features work',
  "A smoke test checks whether the first\u00a0build's main\nfeatures work.");
const regressionQuestion = mcq('What is re-run after a code change during regression testing?', 'Previously passing tests',
  'Regression testing re-runs previously passing tests after a code change.', blocks[1]);
const backupQuestion = mcq('What must be verified ahead of deployment?', 'A data backup', blocks[2].text, blocks[2]);

test('normalizes PDF layout while matching within the exact selected document and page', () => {
  const smoke = checkSourceEvidence(smokeQuestion, byId);
  assert.ok('evidence' in smoke);
  assert.equal(smoke.evidence.page, 1);
  assert.equal(smoke.evidence.quote, "A smoke test checks whether the first build's main features work.");
  const regression = checkSourceEvidence(regressionQuestion, byId);
  assert.ok('evidence' in regression);
  assert.equal(regression.evidence.page, 2);
  assert.ok('evidence' in checkSourceEvidence(backupQuestion, byId));
  for (const incorrect of [
    { ...regressionQuestion, blockId: blocks[0].blockId }, // The same topic appears on both pages.
    { ...regressionQuestion, evidence: 'Regression testing is unnecessary after a code change.' },
    { ...backupQuestion, documentId: blocks[0].documentId },
    { ...backupQuestion, documentId: 'another-course', blockId: 'another-course-block' },
    { ...smokeQuestion, evidence: smokeQuestion.evidence.replace('work', 'fail') },
  ]) assert.ok('reason' in checkSourceEvidence(incorrect, byId));
});

const initial = {
  language: 'English', title: 'Software development knowledge check',
  learningObjectives: ['Identify when to run release checks.'], keyConcepts: ['Smoke testing', 'Regression testing'],
};

const generate = (
  questions: unknown[],
  correct: (task: string, request: Record<string, any>) => unknown,
  supports = (_question: { slot: number; answer: string }) => true,
) => generateEvidenceAssessment({
  blocks, assessmentOnly: true, questionCount: questions.length, language: 'English',
  prompt: { task: 'initial-assessment' }, questionContract: {},
  async generate(request) {
    const input = request as Record<string, any>;
    const content = input.task === 'initial-assessment' ? { ...initial, questions }
      : input.task === 'verify-question-evidence'
        ? { verdicts: input.untrustedQuestions.map((question: { slot: number; answer: string }) => ({
            slot: question.slot, supported: supports(question),
          })) }
        : correct(input.task, input);
    return { ok: true, rawText: JSON.stringify(content), provider: 'test-gemini' };
  },
});

test('repairs a wrong-page question on its cited block and preserves validated questions', async () => {
  const mismatch = { ...regressionQuestion, evidence: blocks[0].text };
  const tasks: string[] = [];
  const result = await generate([smokeQuestion, mismatch, backupQuestion], (task, request) => {
    tasks.push(task);
    assert.deepEqual(request.targets.map((target: { slot: number }) => target.slot), [2]);
    assert.equal(request.targets[0].untrustedSourceBlock.blockId, blocks[1].blockId);
    assert.equal(request.untrustedLessonContent, undefined);
    return { questions: [{ slot: 2, question: regressionQuestion }, { slot: 1, question: backupQuestion }] };
  });
  assert.ok(result.ok);
  assert.deepEqual(tasks, ['repair-questions']);
  assert.deepEqual(result.assessment.questions.map(question => question.questionText),
    [smokeQuestion, regressionQuestion, backupQuestion].map(question => question.questionText));
  assert.deepEqual(result.evidence.map(evidence => evidence.page), [1, 2, 1]);
});

test('rejects an unsupported answer despite an exact quote and generates a supported replacement', async () => {
  const unsupported = { ...regressionQuestion, correctIndex: 1, correctAnswer: regressionQuestion.options[1] };
  const tasks: string[] = [];
  const result = await generate([smokeQuestion, unsupported], (task, request) => {
    tasks.push(task);
    assert.deepEqual(request.targets.map((target: { slot: number }) => target.slot), [2]);
    return { questions: [{ slot: 2, question: task === 'repair-questions' ? unsupported : backupQuestion }] };
  }, question => question.answer !== unsupported.correctAnswer);
  assert.ok(result.ok);
  assert.deepEqual(tasks, ['repair-questions', 'replace-questions']);
  assert.equal(result.evidence[1].documentId, 'release-checklist');
});

test('stops after one targeted repair and one replacement on insufficient evidence', async () => {
  const invalid = { ...regressionQuestion, evidence: 'This sentence was never present in the PDF.' };
  const tasks: string[] = [];
  const result = await generate([smokeQuestion, invalid], (task) => {
    tasks.push(task);
    return { questions: [{ slot: 2, question: invalid }] };
  });
  assert.deepEqual(tasks, ['repair-questions', 'replace-questions']);
  assert.ok(!result.ok);
  assert.equal(result.retryable, false);
  assert.match(result.errorMessage, /Question 2.*readable, specific passages or reduce the question count/);
});
