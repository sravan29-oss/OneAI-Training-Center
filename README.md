# One AI Training Center

A React, Vite, Express, and PostgreSQL/Prisma learning management system for the 30-day Complete AI Training Program and instructor-managed courses.

## Local setup

Use Node.js 22.12 or newer, npm, and Docker Desktop. The bundled PostgreSQL service listens on loopback port 15432. You can use an existing PostgreSQL instance by setting `DATABASE_URL`.

From PowerShell in the project directory:

```powershell
node scripts/setup-local.mjs
docker compose up -d --wait postgres
npm.cmd ci
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run dev
```

Open [the local website](http://localhost:5173). The API listens at [the local health endpoint](http://localhost:4000/api/health). The setup script generates credentials in `.env`. Use `ADMIN_EMAIL` and `ADMIN_PASSWORD` to sign in at `/login/admin`, then create and assign faculty or author courses in **Courses & lessons**.

## Environment

| Variable | Where | Value |
| --- | --- | --- |
| `DATABASE_URL` | API, migration, seed | Direct PostgreSQL connection URL |
| `POSTGRES_PASSWORD` | Local Docker Compose | PostgreSQL password |
| `JWT_SECRET` | API | At least 32 characters of random secret material |
| `WEB_ORIGIN` | API | Exact browser-facing origin with no trailing slash |
| `PORT` | API | Defaults to `4000` locally |
| `NODE_ENV` | API | Use `production` for HTTPS cookie settings and S3 requirement |
| `TRUST_PROXY` | API | Defaults to `0` (`1` behind Render proxy) |
| `VITE_API_URL` | Web build | API origin including scheme without `/api` (empty for Vite proxy) |
| `TEST_DATABASE_URL` | Tests | Migrated and seeded PostgreSQL URL for integration tests |
| `MAX_UPLOAD_MB` | API | Optional max teaching-material upload size in MB (default `64`) |
| `TEACHING_FILE_DIR` | API | Private local object storage folder for dev (default `.private-materials`) |
| `TEACHING_S3_BUCKET` | API | Private S3/R2/MinIO bucket name for production object storage |
| `TEACHING_S3_ENDPOINT` | API | Optional custom S3-compatible endpoint URL |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | API | Credentials for `TEACHING_S3_BUCKET` |
| `TEACHING_SCAN_URL` | API | Optional HTTP malware-scanning webhook |
| `TUTOR_API_KEY` or `OPENAI_API_KEY` | API | Optional OpenAI-compatible API key for AI Tutor |
| `TUTOR_BASE_URL`, `TUTOR_MODEL` | API | Optional OpenAI-compatible endpoint & model (default `gpt-4o-mini`) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | API | Optional Google Gemini API key & model (default `gemini-3.5-flash-lite`) |
| `TUTOR_ALLOW_GENERAL` | API | Set `true` to allow clearly labeled general AI knowledge beyond lesson excerpts |
| `TUTOR_DAILY_LIMIT` | API | Daily AI Tutor question limit per student (default `80`) |

## Key workflows

- **Visual Course Builder & Studio**: Create courses, reorder weeks and lessons, upload course thumbnails, configure sequential day/week locking and completion rules, edit 15 rich-text bilingual lesson sections (including KaTeX math, tables, code blocks, callouts, and images), preview the student view, inspect version history, and run the `Draft -> Submit for review -> Approve -> Publish` workflow.
- **Personal Content Upload & Security**: Upload PDF, DOC, DOCX, PPT, PPTX, JPG, JPEG, PNG, WEBP, MP4, WEBM, TXT, MD, and CSV materials with upload progress, rename, replace, reorder, publish/unpublish, and download permission controls. Stored privately outside PostgreSQL and served via short-lived signed URLs after backend permission & lock checks.
- **Embedded PDF Viewer & Video Lectures**: Students read multiple PDFs in-portal with page navigation, zoom, fullscreen, and gated downloads; watch YouTube videos, YouTube playlists, direct MP4/WebM links, or uploaded videos with playback tracking and explicit completion confirmation.
- **Mandatory Sequential Learning**: Backend APIs (`pathState`, `requireLessonRelease`, `requireActivity`) lock downstream sections and future days/weeks until required sections, video confirmations, quiz passes, and faculty assignment approvals are satisfied.
- **Context-Aware AI Tutor & Faculty Doubts**: Grounded RAG over unlocked published sections and extracted PDF/DOCX/PPTX/TXT content in English and Telugu, plus multi-turn lesson discussions and faculty doubt filtering.

## Build and test

```powershell
npm.cmd run build
$env:TEST_DATABASE_URL = node --env-file=.env -p "process.env.DATABASE_URL"
npm.cmd test
$env:PLAYWRIGHT_CHANNEL = "chrome"
npm.cmd run test:browser
```

`npm start` runs the compiled API (`dist/server/index.js`). The client build is in `dist-web`. See [REST API reference](docs/api.md).

## Existing Vercel and Render deployment

Deploy the same Git commit to both services. Render applies Prisma migrations before starting the API. On the existing Free Render Web Service, use build command `npm ci --include=dev && npm run build:api && npm run db:migrate && npm run db:seed`, start command `npm start`, and health path `/api/health`. The existing Supabase database does not need to be recreated. These steps use the existing dashboard service and Supabase instance.

| Render variable | Value |
| --- | --- |
| `DATABASE_URL` | Private Supabase Session pooler URI, port 5432 |
| `JWT_SECRET` | Existing secret, at least 32 characters. Keep it stable across deploys. |
| `WEB_ORIGIN` | `https://one-ai-training-center.vercel.app` |
| `NODE_ENV` | `production` |
| `TRUST_PROXY` | `1` |
| `PORT` | `10000` or the Render default |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Initial administrator only. Seeding does not change existing accounts. |
| `TEACHING_S3_BUCKET`, `TEACHING_S3_ENDPOINT`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Private object storage for file uploads |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional tutor settings |
| `SARVAM_API_KEY` | Optional backend-only key for Indian teacher voices |
| `SARVAM_TTS_DAILY_CHAR_LIMIT`, `SARVAM_TTS_USER_DAILY_CHAR_LIMIT` | Optional daily generation limits. The defaults are 10,000 characters across the training center and 4,000 per student. |
| `SARVAM_TTS_INR_PER_1000` | Optional cost estimate rate for admin diagnostics. The default is ₹2 per 1,000 characters. |

On Vercel set `VITE_API_URL=https://oneai-training-center.onrender.com` with no `/api` suffix. The committed Vercel build command sets `VITE_SAME_ORIGIN_AUTH=1`. If using a dashboard build override, use `VITE_SAME_ORIGIN_AUTH=1 npm run build:web` and output directory `dist-web`. The `/api/auth/*` rewrite in `vercel.json` makes login, profile, refresh and logout use the site origin. Other API requests and uploads continue directly to Render. Users with an existing Render-domain cookie must sign in once after this change to receive a cookie on the Vercel domain.

After deploy, check the Render `/api/health`, the Vercel `/api/auth/refresh?restore=1` POST response, and a portal reload. Access tokens renew automatically until the 30-day sign-in session ends. Student, faculty, and admin portals have separate refresh cookies. An assigned draft stays private until published. Revoking an enrollment keeps the enrollment and progress records. Assigning it again restores access if the course is published.

In AI Tutor, students can select an enrolled course and leave Day & Lesson set to **Whole course**. The tutor uses published course material, searchable PDF text, and unlocked lessons. Scanned PDFs need searchable text for tutoring. Re-upload PDFs above 12 MB if they were uploaded before PDF text indexing was added.

Set `SARVAM_API_KEY` in the backend environment to enable Bulbul V4 Flash teacher voices. Keep the key out of the frontend environment and Git. In **AI Tutor → Voice settings**, select an Indian English or Telugu voice, preview it, or choose **Browser voices**. The player reads the displayed reply in order and applies speed changes without generating the audio again.

The authenticated `GET /api/tutor/voice` endpoint lists the configured voices. `POST /api/tutor/voice` generates one MP3 segment or a fixed preview. `GET /api/tutor/voice/usage` is restricted to administrators. Admins can see the daily totals in **System settings → Teacher voice usage**. Limits reset at midnight IST. The estimate counts characters reserved before calling the provider, so failed or timed-out requests can make it higher than the provider's actual bill. The private audio cache is bounded in memory and expires after one hour. [Sarvam pricing](https://docs.sarvam.ai/api/getting-started/pricing)

Students can open a published course PDF in **My courses** and click **Finish PDF**. Completing all published course PDFs enables assessments that meet the existing lesson release rules. To set up a follow-on course, open it in Course Builder and select its prerequisite under **Release rules & enrollment → Unlock after finishing PDFs in**. Students need an enrollment in both courses.
