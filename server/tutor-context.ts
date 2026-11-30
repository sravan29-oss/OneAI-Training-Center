import type { TutorIntent } from '../shared/tutor-chat.js';

const genericWords = new Set(['about', 'basics', 'course', 'day', 'explain', 'for', 'from', 'fundamentals', 'how', 'intro', 'introduction', 'lesson', 'module', 'the', 'today', 'week', 'what', 'with']);
const terms = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])]
  .filter(word => word.length >= 3 && !genericWords.has(word));

export function tutorIntent(question: string, options: {
  selected: boolean; topics: string[]; previousQuestion?: string; previouslyGrounded?: boolean;
  grounding?: 'auto' | 'course';
}): { intent: TutorIntent; retrieve: boolean; query: string } {
  const followUp = /^(?:(?:and|okay|ok|thanks|now)[ ,]+)*(?:(?:can you |please )?(?:explain|expand on|summari[sz]e|translate|shorten|show|make) (?:it|that|this|the (?:same|above|previous|last))\b(?!\s+(?:lesson|course|module|week|pdf|document|handout|section|page)\b)|(?:give|show)(?: me)? (?:another|an|a simple) example\b|(?:why|how)\??$|what about (?:it|that)\b|in (?:simple )?(?:telugu|english|tenglish)\b|.*(?:తెలుగులో|ఉదాహరణ ఇవ్వండి))/iu.test(question);
  const document = /\b(?:pdfs?|pdflo|handout|uploaded (?:file|notes|material)|(?:the|our|this|attached|course) document|(?:page|slide)\s+\d+)\b|పీడీఎఫ్/u.test(question.toLowerCase());
  const course = /\b(?:our|this|today['’]?s|current|my|selected|the|ee|mana|ivvala)\s+(?:course|lesson|week|module|section|class|syllabus|course notes)\b|\b(?:syllabus|week\s+\d+|day\s+\d+)\b|పాఠం|కోర్సు/u.test(question.toLowerCase());
  const queryTerms = new Set(terms(question));
  const topic = options.topics.some(title => {
    const normalized = title.toLowerCase().trim();
    return (normalized.length >= 5 && question.toLowerCase().includes(normalized))
      || terms(title).filter(term => queryTerms.has(term)).length >= 2;
  });
  const retrieve = options.selected && (document || course || topic || options.grounding === 'course'
    || (followUp && Boolean(options.previouslyGrounded)));
  return {
    intent: document ? 'document' : course || options.grounding === 'course' ? 'course'
      : followUp && options.previousQuestion ? 'follow-up' : retrieve ? 'mixed' : 'general',
    retrieve,
    query: followUp && options.previousQuestion && !document && !course ? options.previousQuestion + '\n' + question : question,
  };
}
