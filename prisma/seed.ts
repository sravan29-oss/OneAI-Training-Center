import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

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
