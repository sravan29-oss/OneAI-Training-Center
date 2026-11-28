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
| `GEMINI_API_KEY`, `GEMINI_MODEL` | API | Optional Google Gemini API key & model (default `gemini-2.5-flash`) |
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
