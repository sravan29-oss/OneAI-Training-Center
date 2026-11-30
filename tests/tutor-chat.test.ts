import assert from 'node:assert/strict';
import test from 'node:test';
import { tutorIntent } from '../server/tutor-context.js';
import { readEventData } from '../shared/sse.js';

test('chat routing uses course context for documents and grounded follow-ups, and skips it for unrelated questions', () => {
  const selected = { selected: true, topics: ['Machine learning fundamentals', 'Neural network activation'] };
  assert.equal(tutorIntent('What does our uploaded PDF say?', selected).intent, 'document');
  assert.equal(tutorIntent("Can you explain today's lesson?", selected).retrieve, true);
  assert.equal(tutorIntent('When was the first iPhone released?', selected).retrieve, false);
  assert.equal(tutorIntent('How does neural network activation work?', selected).intent, 'mixed');
  assert.equal(tutorIntent('Can you explain this lesson?', selected).intent, 'course');
  const follow = tutorIntent('Explain that in Telugu', { ...selected, previousQuestion: 'What does this PDF say?', previouslyGrounded: true });
  assert.deepEqual(follow, { intent: 'follow-up', retrieve: true, query: 'What does this PDF say?\nExplain that in Telugu' });
  assert.equal(tutorIntent('Explain photosynthesis', { selected: false, topics: [] }).intent, 'general');
});

test('SSE parser preserves Unicode across chunk boundaries and ignores keepalives', async () => {
  const sample = 'అర్థం';
  const raw = new TextEncoder().encode(': keepalive\r\n\r\ndata: ' + JSON.stringify({ delta: sample }) + '\r\n\r\ndata: done\n\n');
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of raw) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const events = [];
  for await (const entry of readEventData(new Response(body))) events.push(entry);
  assert.deepEqual(events, [JSON.stringify({ delta: sample }), 'done']);
});
