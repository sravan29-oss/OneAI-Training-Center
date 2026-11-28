import assert from 'node:assert/strict';
import test from 'node:test';
import { curriculum } from '../prisma/lessons/index.js';
import { lessonContent } from '../shared/content.js';
import { curriculumQuality } from '../shared/curriculum-quality.js';
import { calculateScore, fileKind } from '../server/rules.js';

test('all 30 daily lessons have schema-valid bilingual content and quizzes', () => {
  assert.deepEqual(curriculum.map(lesson => lesson.day), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.deepEqual(curriculum.filter(item => item.required).map(item => item.day), [7, 14, 21, 30]);
  for (const lesson of curriculum) {
    assert.match(lesson.content.theoryTe[0], /[\u0C00-\u0C7F]/);
    lessonContent.parse(lesson.content);
    assert.equal(lesson.quiz.length, lesson.day === 30 ? 8 : lesson.required ? 5 : 3);
    for (const question of lesson.quiz) assert.ok(question.options[question.correct]);
  }
  const records = curriculum.map(lesson => ({
    id: String(lesson.day), content: lesson.content,
    assignments: [{ instructions: lesson.content.assignment, instructionsTe: lesson.content.assignmentTe }],
    quizzes: [{ questions: lesson.quiz.map(question => ({
      ...question, options: question.options.map((text, index) => ({ text, correct: index === question.correct })),
    })) }],
  }));
  const quality = curriculumQuality(records);
  assert.deepEqual(quality.map((result, index) => ({ day: index + 1, ...result })).filter(result => !result.complete), []);
  assert.equal(curriculumQuality([{ ...records[0], assignments: [] }])[0].complete, false);
  assert.equal(curriculumQuality([{ ...records[0], content: { ...records[0].content, stepsTe: undefined } }])[0].complete, false);
  assert.deepEqual(curriculumQuality([records[0], { ...records[0], id: 'repeat' }])[0].duplicates, ['Practical input', 'Assignment', 'Quiz question']);
  assert.match(curriculum[0].content.practical!.input.en, /tomato leaf/i);
  assert.match(curriculum[0].content.assignment, /five real-world AI applications/i);
});
test('scores unanswered questions in the denominator', () => {
  const questions = ['a', 'b', 'c'].map(id => ({ id, options: [{ id: id + '1', correct: true }] }));
  assert.equal(calculateScore(questions, { a: 'a1', b: 'b1' }), 67);
  assert.equal(calculateScore(questions, {}), 0);
});
test('attachment validation checks file content and allowed extension', () => {
  assert.equal(fileKind('work.pdf', Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.equal(fileKind('work.pdf', Buffer.from('<script>')), undefined);
  assert.equal(fileKind('work.svg', Buffer.from('<svg>')), undefined);
  assert.equal(fileKind('work.md', Buffer.from('తెలుగు')), 'text/plain');
});

