export type TutorMode = 'learning' | 'conversation';
export type TutorIntent = 'general' | 'course' | 'document' | 'mixed' | 'follow-up';
export type TutorCitation = { source: string; kind: string };
export type TutorReply = {
  configured: boolean;
  threadId: string | null;
  answer: string;
  citations: TutorCitation[];
  provider: string;
  usedGeneralKnowledge: boolean;
  intent: TutorIntent;
  replacedMessageId?: string;
};
