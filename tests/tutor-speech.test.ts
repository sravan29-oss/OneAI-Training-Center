import assert from 'node:assert/strict';
import test from 'node:test';
import { speechChunks, speechLanguage, teacherSegments } from '../web/tutor-speech.js';

test('voice language follows the rendered explanation and supports mixed Telugu terminology', () => {
  assert.equal(speechLanguage('Artificial Intelligence learns from examples.', 'te'), 'en');
  assert.equal(speechLanguage('కృత్రిమ మేధస్సు ఉదాహరణల నుండి నేర్చుకుంటుంది (AI).', 'en'), 'te');
  assert.equal(speechLanguage('人工知能は例から学習します。', 'en'), null);
});

test('teacher audio keeps Telugu words, technical terms, English phrases and their original order', () => {
  const text = 'టోకెన్ అంటే text యొక్క భాగం. ఉదాహరణకు, a language model predicts tokens. పాఠం మూడు భాగాలు.';
  const segments = teacherSegments(text, 'te');
  assert.deepEqual(segments, [
    { text: 'టోకెన్ అంటే text యొక్క భాగం.', language: 'te' },
    { text: 'ఉదాహరణకు,', language: 'te' },
    { text: 'a language model predicts tokens.', language: 'en' },
    { text: 'పాఠం మూడు భాగాలు.', language: 'te' },
  ]);
  assert.equal(segments.map(segment => segment.text).join(' '), text);
  assert.ok(teacherSegments('One token follows the next. '.repeat(100), 'en').every(segment => segment.text.length <= 600));
});

test('long speech is divided in order, preserving sentence boundaries and Telugu text', () => {
  const english = 'Rao uses a model. It predicts a token. Then it predicts another.';
  assert.deepEqual(speechChunks(english, 'en'), ['Rao uses a model.', 'It predicts a token.', 'Then it predicts another.']);
  const telugu = 'కృత్రిమ మేధస్సు ఉదాహరణల నుండి నేర్చుకుంటుంది.';
  const long = Array<string>(20).fill(telugu).join(' ');
  const chunks = speechChunks(long, 'te');
  assert.equal(chunks.join(' '), long);
  assert.ok(chunks.every(chunk => chunk.length <= 175 && chunk.endsWith('.')));
  const longSentence = 'A model ' + 'uses context '.repeat(30) + 'to predict a token.';
  const split = speechChunks(longSentence, 'en');
  assert.equal(split.join(' '), longSentence);
  assert.ok(split.every(chunk => chunk.length <= 175));
});
