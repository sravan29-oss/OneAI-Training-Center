import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
const dbPassword = randomBytes(24).toString('hex');
const values = {
  DATABASE_URL: 'postgresql://postgres:' + dbPassword + '@127.0.0.1:15432/one_ai?schema=public',
  POSTGRES_PASSWORD: dbPassword,
  JWT_SECRET: randomBytes(48).toString('hex'),
  ADMIN_EMAIL: 'admin@one-ai.local',
  ADMIN_PASSWORD: randomBytes(24).toString('hex'),
};
const env = template.replace(/^([A-Z_]+)=$/gm, (line, key) => key in values ? key + '=' + values[key] : line);
try {
  writeFileSync(new URL('../.env', import.meta.url), env, { flag: 'wx', mode: 0o600 });
  console.log('Created .env. Read ADMIN_EMAIL and ADMIN_PASSWORD there to sign in locally.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('Using the existing .env file.');
}

