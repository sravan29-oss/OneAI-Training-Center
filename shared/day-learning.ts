import { z } from 'zod';

export const dayLearningPolicySchema = z.object({
  passPercent: z.number().int().min(1).max(100).default(70),
  questionCount: z.number().int().min(2).max(25).default(10),
  maxAttempts: z.number().int().min(1).max(20).default(3),
  timeLimitMinutes: z.number().int().min(1).max(120).default(15),
  pdfMinPages: z.number().int().min(0).max(20).default(1),
  videoMinPercent: z.number().int().min(0).max(100).default(80),
  revealExplanations: z.boolean().default(true),
});

export type DayLearningPolicy = z.infer<typeof dayLearningPolicySchema>;

export const dayMaterialSchema = z.object({
  description: z.string().trim().max(8000).default(''),
  objectives: z.string().trim().max(4000).default(''),
  topics: z.string().trim().max(4000).default(''),
  minutes: z.number().int().min(1).max(600).default(30),
  videos: z.array(z.object({
    url: z.url({ protocol: /^https?$/ }).max(2000),
    transcript: z.string().trim().max(60000).default(''),
  })).max(5).default([]),
});

export type DayMaterial = z.infer<typeof dayMaterialSchema>;

export const preparedLessonSchema = z.object({
  overview: z.string().trim().min(20).max(12000),
  sections: z.array(z.object({
    title: z.string().trim().min(2).max(180),
    explanation: z.string().trim().min(20).max(4000),
    sourceReferences: z.array(z.string().trim().min(2).max(520)).min(1).max(12),
  })).min(1).max(16),
});

export type PreparedLesson = z.infer<typeof preparedLessonSchema>;
