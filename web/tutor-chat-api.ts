
import { authenticatedResponse } from './api';
import { readEventData } from '../shared/sse';
import type { TutorMode, TutorReply } from '../shared/tutor-chat';

export type TutorTurn = {
  question?: string;
  courseId?: string;
  weekId?: string;
  lessonId?: string;
  section?: string;
  threadId?: string;
  language: 'en' | 'te';
  mode: TutorMode;
  grounding: 'auto' | 'course';
  regenerate?: boolean;
};

export async function streamTutorReply(turn: TutorTurn, signal: AbortSignal, update: (text: string) => void) {
  const response = await authenticatedResponse('/tutor/ask', {
    method: 'POST',
    headers: { Accept: 'text/event-stream' },
    body: JSON.stringify(turn),
    signal,
  });
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return await response.json() as TutorReply;
  let text = '';
  let reply: TutorReply | undefined;
  for await (const data of readEventData(response)) {
    const event = JSON.parse(data) as { delta?: string; reply?: TutorReply; error?: string };
    if (event.error) throw new Error(event.error);
    if (event.reply) reply = event.reply;
    if (event.delta) {
      text += event.delta;
      update(text);
    }
  }
  if (reply) return reply;
  throw new Error('The response was interrupted. Please try again.');
}
