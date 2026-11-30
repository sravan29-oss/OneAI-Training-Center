export const teacherVoices = [
  { id: 'shubh_en_narration_gentle', language: 'en-IN', gender: 'male', label: 'Indian English Male · Shubh' },
  { id: 'simran_en_edtech', language: 'en-IN', gender: 'female', label: 'Indian English Female · Simran' },
  { id: 'tarun_te_narration', language: 'te-IN', gender: 'male', label: 'Telugu Male · Tarun' },
  { id: 'kavitha_te_narration', language: 'te-IN', gender: 'female', label: 'Telugu Female · Kavitha' },
] as const;

export type TeacherVoice = typeof teacherVoices[number];
export type TeacherVoiceRequest = { voiceId: TeacherVoice['id'] } & (
  { kind: 'preview' } | { kind: 'explanation'; language: TeacherVoice['language']; text: string }
);
export type TeacherVoiceStatus = { configured: boolean; provider: string; model: string; voices: TeacherVoice[] };
export type TeacherVoiceUsage = {
  provider: string; model: string; configured: boolean; day: string; characters: number;
  estimatedInr: number; pricePerThousand: number; dailyLimit: number; userDailyLimit: number;
};

export const teacherSegmentLimit = 600;

export const teacherPreviews = {
  'en-IN': 'A language model predicts the next token. For example, if the learning rate is 0.01, the model adjusts its parameters in small steps.',
  'te-IN': 'భాషా మోడల్ తదుపరి టోకెన్‌ను అంచనా వేస్తుంది. ఉదాహరణకు, learning rate 0.01 అయితే, మోడల్ తన పరామితులను చిన్న దశల్లో సవరిస్తుంది.',
};
