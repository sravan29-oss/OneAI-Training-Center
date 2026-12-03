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
| `SARVAM_TTS_ENABLED` | Optional backend opt-in to Sarvam TTS. Defaults to off. |
| `SARVAM_API_KEY` | Backend-only key required when Sarvam TTS is enabled. |
| `SARVAM_TTS_DAILY_CHAR_LIMIT`, `SARVAM_TTS_USER_DAILY_CHAR_LIMIT` | Optional daily generation limits. The defaults are 10,000 characters across the training center and 4,000 per student. |
| `SARVAM_TTS_INR_PER_1000` | Optional cost estimate rate for admin diagnostics. The default is ₹2 per 1,000 characters. |

On Vercel set `VITE_API_URL=https://oneai-training-center.onrender.com` with no `/api` suffix. The committed Vercel build command sets `VITE_SAME_ORIGIN_AUTH=1`. If using a dashboard build override, use `VITE_SAME_ORIGIN_AUTH=1 npm run build:web` and output directory `dist-web`. The `/api/auth/*` rewrite in `vercel.json` makes login, profile, refresh and logout use the site origin. Other API requests and uploads continue directly to Render. Users with an existing Render-domain cookie must sign in once after this change to receive a cookie on the Vercel domain.

### Verify a day-wise AI course

1. Deploy the same commit to the existing Render service and Vercel. Keep the Supabase `DATABASE_URL`. A release ending at `20261203000000_day_learning` contains 14 migrations. Course-level material generation adds `20261203010000_course_material_generation` as migration 15.
2. Confirm that `GEMINI_API_KEY` and private teaching storage are configured on Render. A Free service requires private object storage because its filesystem is ephemeral. Run `npm run db:migrate` in the existing build command on a Free service or in the pre-deploy step on a paid service. Confirm the deployment logs include `20261203010000_course_material_generation` and that `/api/health` returns `200` with `X-Release-Commit` matching the release SHA. Render health checks the migration ledger before reporting the header. [Render deploy steps](https://render.com/docs/deploys) · [Render filesystem limits](https://render.com/docs/free)
3. With the production connection supplied securely in the deployment environment, run `npx prisma migrate status` and `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` from the release checkout. Both commands inspect the database. Use [the catalog query](scripts/check-day-learning-db.sql) in the Supabase SQL editor to confirm the migration ledger, columns, indexes, and foreign keys in a read-only transaction. The expected result has a day-learning application timestamp, zero unfinished migrations, and empty `missing` arrays. [Prisma CLI reference](https://www.prisma.io/docs/orm/v7/reference/prisma-cli-reference)
4. Deploy the same commit on Vercel. Confirm `VITE_API_URL` points to the existing Render service and verify `WEB_ORIGIN` matches the live Vercel origin. Then run the following checks using a private test course and test enrollments.
5. Sign in as an administrator and create a private three-day course. Open **Courses and lessons → Day-wise AI course setup**. Set two questions per day, a 100% pass score and two attempts. Add a text PDF for Day 1, a short teaching video for Day 2, and a PDF plus a legible teaching image for Day 3. Save the materials.
6. Wait for each day to reach **Ready for review**. Open each preview and compare the generated lesson and correct answers with the cited sources. If a video needs a transcript, add one to its URL entry or replace the file with a supported clip. Retry generation after correcting the source. Publish the day-wise course and enroll two test students.
7. As the first student, try opening Day 2 directly and confirm it is locked. Open Day 1, view the required PDF pages, and select **Finish Learning**. Check that the assessment opens and Day 2 stays locked until a passing score. Fail one attempt, pass the next, and confirm Day 2 unlocks.
8. Play the Day 2 video until the configured percentage is reached. Finish learning and pass its assessment. Sign out and back in, then open Day 3 and confirm its PDF and image are available. Check that the second student still has Day 2 locked. Verify an enrolled student can open a published file and that access without authorization is denied.
9. In the staff course panel, verify both students' records. Upload the same PDF again and confirm it reuses the existing file and generation job. Regenerate the test assessment and confirm earlier test attempts stay in history. Use a test enrollment to verify that an authorized reset or override is recorded with its reason.

Course creation and publication use the existing administrator permissions. Assigned faculty can configure materials, monitor generation, retry, and manage attempts for students assigned to them. External video support depends on embeddable playback and accessible captions or a supplied transcript. The browser reports PDF and video progress and students explicitly confirm that they have finished.

### Generate directly from uploaded course materials

1. Create a draft course and upload private PDFs in its resource manager. Assign a day or module if the curriculum already has a known placement. With automatic generation enabled, standalone uploads to a draft course without authored lessons queue a plan. Repeated requests for the same sources and options reuse their jobs.
2. Open **Assessments → AI Automatic Assessment Generator**. Choose **Entire Course**, **Course Day / Module**, or **Individual Uploaded File**. Choose the language and whether to generate learning content, an assessment, or both. The activity list reports extraction status per file and provides previews and retries.
3. Publish the generated course plan after each day has a validated lesson and assessment from its current sources. If you generated them separately, use the same target language. To check existing courses, use the separate existing-lesson generator or generate new draft days from files while retaining the original lessons.
4. Enroll private test students, confirm the generated PDF is viewable by an enrolled learner, and complete the finish, fail, and pass checks above. For the PDF-only browser test, use the same live-browser command below.

The API integration suite uses `TEST_DATABASE_URL` on a migrated local database. To exercise Gemini and real media in the browser, use a separate disposable `DATABASE_URL`, local teaching storage, and set `DAY_LEARNING_LIVE_BROWSER=1` before running `npm run test:browser -- tests/browser/day-learning.spec.ts`. The test sends synthetic materials through the configured Gemini integration.

After deploy, check the Render `/api/health`, the Vercel `/api/auth/refresh?restore=1` POST response, and a portal reload. Access tokens renew automatically until the 30-day sign-in session ends. Student, faculty, and admin portals have separate refresh cookies. An assigned draft stays private until published. Revoking an enrollment keeps the enrollment and progress records. Assigning it again restores access if the course is published.

In AI Tutor, students can select an enrolled course and leave Day & Lesson set to **Whole course**. The tutor uses published course material, searchable PDF text, and unlocked lessons. Scanned PDFs need searchable text for tutoring. Re-upload PDFs above 12 MB if they were uploaded before PDF text indexing was added.


### AI Tutor chat and voice

The tutor reuses the authenticated `/api/tutor/ask` and `/api/tutor/threads` routes and the existing conversation tables. Select **General chat** in the **Course** menu to ask questions without enrollment. With a course selected, questions about the course, its documents and relevant follow-ups use scoped material. The composer's **Search course materials** action explicitly enables retrieval for that conversation view. General questions skip retrieval. Replies can use Markdown and cite the numbered excerpts used in the answer.

The browser requests a text event stream. The server relays Gemini or compatible-provider deltas, then saves the completed turn. Stop generating aborts the request and discards partial output on the server. The history selector loads recent conversations in the selected course, week or lesson, or in General chat. The model sees up to 10 recent messages, each capped at 2,400 characters, plus relevant excerpts when applicable. Access checks still apply to course evidence. The tutor never reads faculty notes, answer keys or other students' records as retrieval context.

Learning mode provides more detail. Conversation mode favors short, spoken-friendly answers. The microphone button dictates into the composer. The waveform button opens a continuing voice session using the browser's speech recognizer over HTTPS. Raw microphone audio stays outside this application's API and may be processed by the browser vendor's service. Only submitted transcripts go to the tutor. Supported desktop Chrome versions use an echo-cancelled microphone track. Other supported browsers use their native microphone recognition. New recognition results can interrupt speech, and the tutor filters phrases that match the current reply. Headphones reduce echo. Recognition language, support for mixed-language utterances, and installed playback voices vary by device. When voice fails, the conversation is still available as text.

Browser synthesis is the default. Text replies play only on request unless the student enables auto-read. Voice conversations speak automatically unless disabled. When English and Telugu voices are both installed, playback can switch between them for mixed replies. If an installed voice is missing, read the transcript or install a compatible system voice.

#### Costs and deployment

- Keep the existing `GEMINI_API_KEY` and `GEMINI_MODEL` on the Render backend. The tutor uses that provider's existing account quota. It does not add a speech recognition subscription or a paid fallback.
- Keep `SARVAM_TTS_ENABLED=false` for browser-only voice at no added API cost. To opt in to Sarvam, set `SARVAM_TTS_ENABLED=true` and a private `SARVAM_API_KEY` on Render, then select **Indian teacher voices** in the tutor. Configure character limits to match the budget. The setting does not guarantee free credit availability. [Sarvam pricing](https://docs.sarvam.ai/api/getting-started/pricing#text-to-speech)
- Deploy the Render backend first using the existing API build and start commands, then deploy the Vercel frontend with the existing `VITE_API_URL`. This feature uses the existing database schema. No additional migration, billing plan, or frontend secret is required.
- Use a student account to verify a general chat, a published PDF citation, and a microphone turn on each supported device. The API's Markdown stream and browser speech are separate. Voice starts after a response is complete.

#### Self-hosted speech options

AI4Bharat Indic Parler-TTS includes Telugu and English. AI4Bharat Indic-TTS provides Telugu and Indian English inference models. Chatterbox Telugu is a community fine-tune with a documented CUDA example. Their model cards establish language support, but playback clarity, code switching and latency need benchmarks on the target hardware. If you have a suitable machine, run the selected model in a private HTTP worker, benchmark the same English, Telugu and Tenglish prompts there, and adapt the existing backend voice provider interface to that worker. Reuse the authenticated voice route, input limits and cache. The current Render service has no measured capacity for neural inference, so it hosts the LMS API and leaves inference off the Render service. [Indic Parler-TTS model card](https://huggingface.co/ai4bharat/indic-parler-tts) | [Indic-TTS inference](https://github.com/AI4Bharat/Indic-TTS/tree/master/inference) | [Chatterbox Telugu model card](https://huggingface.co/shankarpandala/chatterbox-telugu)


The authenticated `GET /api/tutor/voice` endpoint lists the configured voices. `POST /api/tutor/voice` generates one MP3 segment or a fixed preview. `GET /api/tutor/voice/usage` is restricted to administrators. Admins can see the daily totals in **System settings → Teacher voice usage**. Limits reset at midnight IST. The estimate counts characters reserved before calling the provider, so failed or timed-out requests can make it higher than the provider's actual bill. The private audio cache is bounded in memory and expires after one hour. [Sarvam pricing](https://docs.sarvam.ai/api/getting-started/pricing)

Students can open a published course PDF in **My courses** and click **Finish PDF**. Completing all published course PDFs enables assessments that meet the existing lesson release rules. To set up a follow-on course, open it in Course Builder and select its prerequisite under **Release rules & enrollment → Unlock after finishing PDFs in**. Students need an enrollment in both courses.
