import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { defaultAutoAssessmentPolicy } from '../shared/assessment.js';

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 }),
});

/**
 * Idempotent baseline seed.
 * Never creates or overwrites courses, demo curricula, lessons, assignments, or student progress.
 */
async function main() {
  for (const name of ['STUDENT', 'FACULTY', 'ADMIN'] as const) {
    await db.role.upsert({ where: { name }, create: { name }, update: {} });
  }

  await db.setting.upsert({
    where: { key: 'certificateAttendancePercent' },
    update: {},
    create: { key: 'certificateAttendancePercent', value: '0' },
  });
  await db.setting.upsert({
    where: { key: 'autoAssessmentEnabled' },
    update: {},
    create: { key: 'autoAssessmentEnabled', value: 'true' },
  });
  await db.setting.upsert({
    where: { key: 'autoAssessmentPublishMode' },
    update: {},
    create: { key: 'autoAssessmentPublishMode', value: 'AUTO_PUBLISH' },
  });
  const existingDefaults = await db.setting.findUnique({ where: { key: 'autoAssessmentDefaults' } });
  const legacyDefaults = JSON.stringify({
    timeLimitMinutes: 15,
    passPercent: 70,
    maxAttempts: 3,
    requiredForCertification: true,
    languageMode: 'auto',
    mcqCount: 10,
    trueFalseCount: 5,
    fillBlankCount: 5,
    shortAnswerCount: 3,
    scenarioCount: 2,
    includeCodingWhenRelevant: true,
  });
  await db.setting.upsert({
    where: { key: 'autoAssessmentDefaults' },
    update: existingDefaults?.value === legacyDefaults ? { value: JSON.stringify(defaultAutoAssessmentPolicy) } : {},
    create: { key: 'autoAssessmentDefaults', value: JSON.stringify(defaultAutoAssessmentPolicy) },
  });

  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (email || password) {
    if (!email?.includes('@') || !password || password.length < 10 || Buffer.byteLength(password) > 72) {
      throw new Error(
        'Set a valid ADMIN_EMAIL and an ADMIN_PASSWORD with at least 10 characters and at most 72 UTF-8 bytes.',
      );
    }
    await db.user.upsert({
      where: { email },
      update: {},
      create: {
        email,
        name: 'Platform administrator',
        roleName: 'ADMIN',
        passwordHash: await bcrypt.hash(password, 12),
      },
    });
  }

  console.log('Seeded roles, platform settings, and administrator account (no default courses created).');
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
