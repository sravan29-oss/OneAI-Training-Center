# REST API

All paths below are relative to `/api`. Requests use JSON unless specified. Protected requests carry `Authorization: Bearer <accessToken>`. Errors return `{ "error": "message" }`. Authentication issues a short-lived access token and an HTTP-only refresh cookie. Role values are `STUDENT`, `FACULTY`, and `ADMIN`.

## Public & Auth
| Method and path | Access | Request or result |
| --- | --- | --- |
| GET `/health`, `/courses` | Public | Database health, published non-archived courses and visible syllabus |
| POST `/contact` | Public | `name`, `email`, `body` |
| GET `/certificates/:id` | Public | Verify an active certificate |
| GET `/studio/courses/:id/thumbnail` | Public (if published) | Uploaded course thumbnail image |
| POST `/auth/register` | Public | `name`, `email`, `password`; creates student enrollment |
| POST `/auth/login` | Public | `email`, `password`, optional `role` |
| POST `/auth/refresh`, `/auth/logout` | Refresh cookie | Rotate a session or terminate it |
| POST `/auth/refresh?restore=1` | Public | Restore an existing session or return 204 |
| GET, PATCH `/auth/me` | Signed in | Profile; PATCH accepts `name` |

## Student Learning & Sequential Path
| Method and path | Access | Request or result |
| --- | --- | --- |
| GET `/learning/courses`, `/learning/lessons/:id` | Scoped by course | Modules, release access, sections, files, assignments, quizzes, progress, bookmark |
| PUT `/learning/lessons/:id/progress` | Student | Record completion (enforces `pathState` on managed lessons) |
| PUT `/learning/lessons/:id/bookmark` | Student | `saved` boolean |
| GET `/learning/assignments`, POST `/learning/assignments/:id/submissions`, GET `/learning/submissions/:id/file` | Student | View/submit assignments and download own attachments |
| GET `/learning/quizzes`, POST `/learning/quizzes/:id/start`, POST `/learning/quiz-attempts/:id/submit`, GET `/learning/quiz-attempts/:id` | Student | Timed quizzes, graded attempts, and explanations |
| GET `/learning/attendance`, `/learning/announcements`, `/learning/notifications`, PATCH `/learning/notifications/:id` | Signed in / Student | Attendance, announcements, notifications |
| GET `/learning/certificates`, POST `/learning/certificates/:courseId`, GET `/learning/certificates/:id/pdf` | Student / Owner or Admin | Certificate eligibility and PDF download |
| GET `/studio/lessons/:id/path` | Student or Staff | Sequential step status, unlock reasons, remaining requirements, progress |
| PUT `/studio/lessons/:id/workspace` | Student | Save `note`, `lastSection`, `complete`, video `seconds` |
| PUT `/studio/lessons/:id/videos/:sectionId/progress` | Student | Track `watchedSeconds`, `durationSeconds`, `maxPositionSeconds`, explicit `confirmed` boolean |
| GET `/studio/history`, `/studio/notes` | Student | Recent visited lessons with last section and personal study notes |

## Studio, Course Builder, Uploads & Publishing
| Method and path | Access | Request or result |
| --- | --- | --- |
| POST `/studio/courses/:id/thumbnail` | Admin | Upload PNG/JPG/WEBP course thumbnail |
| GET/POST `/studio/courses/:id/resources`, PATCH/DELETE `/studio/resources/:id` | Staff | Course-level reference resources |
| POST `/studio/courses/:id/modules/reorder`, POST `/studio/modules/:id/lessons/reorder` | Admin / Staff | Atomic position/day reordering |
| POST `/studio/modules/:id/days` | Staff | Create new studio lesson |
| GET/PUT `/studio/lessons/:id/prerequisites` | Staff | Configure lesson unlock prerequisites and score/approval gates |
| PUT `/studio/enrollments/:id/lessons/:lessonId/access` | Admin or assigned faculty | Manual per-student lesson unlock override |
| GET `/studio/lessons/:id/editor`, PUT `/studio/lessons/:id/draft` | Staff | Draft sections, readiness checks, optimistic locking, version sync |
| GET `/studio/lessons/:id/versions/:version`, POST `/studio/lessons/:id/versions/:version/restore` | Staff | Inspect or restore historical versions |
| POST `/studio/publication` | Staff (`REVIEW`, `APPROVED`, `CHANGES_REQUESTED`) / Admin (`PUBLISHED`, `UNPUBLISHED`) | Enforced publishing workflow with readiness validation and audit log |
| POST `/studio/lessons/:id/files`, PATCH `/studio/files/:id`, POST `/studio/files/:id/replace`, POST `/studio/lessons/:id/files/reorder`, DELETE `/studio/files/:id` | Staff | Personal teaching file upload, metadata edit, replacement, reorder, deletion |
| GET `/studio/files/:id/link`, GET `/studio/view/:token` | Signed in / Signed token | Short-lived authorized view/download URLs with permission & lock checks |
| POST `/studio/videos/inspect` | Staff | Validate YouTube/playlist/MP4 links |
| GET `/studio/summary` | Staff | Content analytics: courses, modules, drafts, published, incomplete, PDFs, videos |

## AI Tutor & Faculty Doubt Support
| Method and path | Access | Request or result |
| --- | --- | --- |
| GET `/tutor/threads`, DELETE `/tutor/threads/:id`, GET `/tutor/lessons/:id/threads` | Student | List or remove AI tutor conversations |
| POST `/tutor/ask`, POST `/tutor/lessons/:id/ask` | Student | Rate-limited, quota-controlled context-aware RAG tutor |
| GET `/tutor/doubts` | Student / Scoped Staff | Filter by `courseId`, `moduleId`, `week`, `day`, `lessonId`, `studentId`, `status` |
| POST `/tutor/lessons/:id/doubts`, POST `/tutor/doubts/:id/replies`, PUT `/tutor/doubts/:id` | Student / Scoped Staff | Raise questions, multi-turn thread replies, notifications, status resolution |

## Staff & Admin Management
| Method and path | Access | Request or result |
| --- | --- | --- |
| GET `/staff/overview`, `/staff/students`, `/staff/curriculum-quality` | Staff | Scoped analytics, student progress, curriculum quality checks |
| GET `/staff/users`, POST `/staff/faculty`, POST `/staff/admins`, PATCH `/staff/users/:id`, POST `/staff/courses/:id/faculty` | Admin | User, faculty, and course assignment management |
| POST `/staff/enrollments`, `/staff/enrollments/bulk`, PUT `/staff/enrollments/:id/modules/:moduleId/access` | Admin / Scoped Staff | Enrollments and manual week overrides |
| POST/PATCH `/staff/courses`, `/staff/courses/:id/modules`, `/staff/modules/:id`, `/staff/modules/:id/lessons`, `/staff/lessons/:id` | Admin / Scoped Staff | Course, module, and lesson settings |
| GET/POST/PATCH assignments, submissions, quizzes, attendance, announcements, certificates, settings, contacts, audit | Scoped Staff / Admin | Full LMS operational endpoints |
