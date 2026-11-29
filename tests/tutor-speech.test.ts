import assert from 'node:assert/strict';
import test from 'node:test';
import { speechChunks, speechLanguage } from '../web/tutor-speech.js';

test('voice language follows the rendered explanation and supports mixed Telugu terminology', () => {
  assert.equal(speechLanguage('Artificial Intelligence learns from examples.', 'te'), 'en');
  assert.equal(speechLanguage('కృత్రిమ మేధస్సు ఉదాహరణల నుండి నేర్చుకుంటుంది (AI).', 'en'), 'te');
  assert.equal(speechLanguage('人工知能は例から学習します。', 'en'), null);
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
