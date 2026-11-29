import assert from 'node:assert/strict';
import test from 'node:test';
import { aiProviderStatus, geminiProviderError, generateTutorResponse, type TutorRequest } from '../server/ai-provider.js';
import { rank } from '../server/tutor.js';

test('Gemini errors disclose safe categories and retain faculty guidance', () => {
  for (const [status, category] of [[400, 'API_KEY_INVALID'], [429, 'RESOURCE_EXHAUSTED'], [404, 'NOT_FOUND'], [403, 'PERMISSION_DENIED'], [503, 'UNAVAILABLE']] as const) {
    const error = geminiProviderError(status, { error: { status: category, details: [{ reason: category }] } });
    assert.ok(error.message.includes(category));
    assert.match(error.message, /Ask Faculty/);
    assert.equal(error.status, status === 429 ? 429 : 503);
  }
});

test('Telugu questions retrieve the selected English PDF without requiring shared vocabulary', () => {
  const evidence = rank([{ source: 'Document: Instructor PDF', kind: 'teaching_file', text: 'A model predicts the next token from its training.' }], 'అది ఎలా పనిచేస్తుంది?', 'Instructor PDF');
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].kind, 'teaching_file');
});

test('Gemini sends credentials in headers, carries learning context and filters thought parts', async t => {
  const previousFetch = globalThis.fetch;
  const keys = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'TUTOR_API_KEY', 'OPENAI_API_KEY'];
  const previous = keys.map(key => process.env[key]);
  t.after(() => {
    globalThis.fetch = previousFetch;
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
  });
  process.env.GEMINI_API_KEY = 'unit-test-secret';
  process.env.GEMINI_MODEL = 'test-model';
  delete process.env.TUTOR_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const request: TutorRequest = { courseName: 'Published course', weekNumber: 1, dayNumber: 1, lessonTitle: 'Token prediction', currentSection: 'Instructor PDF', language: 'en', question: 'Explain token prediction', evidence: [{ source: 'Instructor PDF', kind: 'teaching_file', text: 'Models predict tokens.' }], history: [] };
  let calls = 0;
  let requestedModel = '';
  globalThis.fetch = async (url, init) => {
    calls++;
    requestedModel = new URL(String(url)).pathname.split('/').at(-1)!.split(':')[0];
    assert.equal(String(url).includes('unit-test-secret'), false);
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'unit-test-secret');
    const sent = JSON.parse(String(init?.body));
    const context = JSON.parse(sent.contents.at(-1).parts[0].text);
    assert.equal(context.course, request.courseName);
    assert.equal(context.week, 1);
    assert.equal(context.day, 1);
    assert.equal(context.lesson, request.lessonTitle);
    assert.equal(context.currentSection, request.currentSection);
    assert.equal(context.officialExcerpts[0].text, request.evidence[0].text);
    assert.equal('studentId' in context, false);
    return Response.json({ candidates: [{ content: { parts: [{ thought: true, text: 'Private reasoning' }, { text: 'Models predict the next token.' }] } }] });
  };
  const result = await generateTutorResponse(request);
  assert.equal(result.provider, 'gemini:test-model');
  assert.equal(requestedModel, 'test-model');
  assert.equal(result.answer, 'Models predict the next token.');
  assert.equal(calls, 1);
  delete process.env.GEMINI_MODEL;
  assert.equal(aiProviderStatus().model, 'gemini-3.5-flash-lite');
  process.env.GEMINI_MODEL = ' models/gemini-2.5-flash ';
  assert.equal(aiProviderStatus().model, 'gemini-3.5-flash-lite');
  const migrated = await generateTutorResponse(request);
  assert.equal(migrated.provider, 'gemini:gemini-3.5-flash-lite');
  assert.equal(requestedModel, 'gemini-3.5-flash-lite');
  assert.equal(calls, 2);
  globalThis.fetch = async () => Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
  await assert.rejects(generateTutorResponse(request), /RESOURCE_EXHAUSTED/);
});
