BEGIN TRANSACTION READ ONLY;

SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied_migrations,
       max(finished_at) FILTER (
         WHERE migration_name = '20261203000000_day_learning' AND rolled_back_at IS NULL
       ) AS day_learning_applied_at,
       max(finished_at) FILTER (
         WHERE migration_name = '20261203010000_course_material_generation' AND rolled_back_at IS NULL
       ) AS material_generation_applied_at,
       count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished_migrations
FROM public._prisma_migrations;

WITH expected_fields(table_name, columns) AS (
  VALUES
    ('Course', ARRAY['dayLearningPolicy', 'strictDays', 'releaseMode']),
    ('CourseModule', ARRAY['courseId', 'position']),
    ('Lesson', ARRAY['moduleId', 'day', 'visible', 'dayLearningMaterial']),
    ('TeachingFile', ARRAY['lessonId', 'objectKey', 'mime', 'published', 'contentDigest', 'pageCount']),
    ('CourseResource', ARRAY['courseId', 'lessonId', 'teachingFileId', 'learningDay', 'learningModuleId', 'contentDigest', 'pageCount']),
    ('ContentProcessingJob', ARRAY['courseId', 'moduleId', 'lessonId', 'assessmentId', 'sourceHash', 'configSnapshot', 'status', 'retryCount', 'generationResult', 'sourceProgress']),
    ('Quiz', ARRAY['courseId', 'moduleId', 'lessonId', 'preparedLesson', 'sourceManifest', 'revision', 'versionGroupId', 'passPercent', 'maxAttempts', 'isPublished']),
    ('Question', ARRAY['quizId', 'questionType', 'difficulty', 'sourceReference']),
    ('QuizOption', ARRAY['questionId', 'correct']),
    ('Enrollment', ARRAY['courseId', 'studentId', 'revokedAt']),
    ('EnrollmentLessonOverride', ARRAY['enrollmentId', 'lessonId', 'unlockedById', 'reason']),
    ('LessonReading', ARRAY['studentId', 'lessonId', 'resourceKey', 'pagesViewed']),
    ('VideoProgress', ARRAY['studentId', 'lessonId', 'sectionKey', 'watchedSeconds', 'durationSeconds']),
    ('DayLearningRecord', ARRAY['studentId', 'lessonId', 'finishedAt', 'attemptsResetAt']),
    ('LessonProgress', ARRAY['studentId', 'lessonId', 'completedAt']),
    ('QuizAttempt', ARRAY['quizId', 'studentId', 'revision', 'number', 'score', 'passed', 'submittedAt']),
    ('QuizAnswer', ARRAY['attemptId', 'questionId', 'optionId']),
    ('AuditLog', ARRAY['actorId', 'action', 'target', 'createdAt'])
),
columns_checked AS (
  SELECT 'columns' AS kind, expected.table_name || '.' || field.column_name AS object_name,
         attribute.attname IS NOT NULL AS present
  FROM expected_fields expected
  CROSS JOIN LATERAL unnest(expected.columns) AS field(column_name)
  LEFT JOIN pg_catalog.pg_attribute attribute
    ON attribute.attrelid = to_regclass(format('public.%I', expected.table_name))
   AND attribute.attname = field.column_name
   AND attribute.attnum > 0 AND NOT attribute.attisdropped
),
expected_indexes(name) AS (
  VALUES ('CourseModule_courseId_position_key'),
         ('Lesson_moduleId_day_key'),
         ('Enrollment_courseId_studentId_key'),
         ('EnrollmentLessonOverride_pkey'),
         ('DayLearningRecord_pkey'),
         ('DayLearningRecord_lessonId_idx'),
         ('LessonProgress_pkey'),
         ('LessonReading_pkey'),
         ('VideoProgress_pkey'),
         ('QuizAttempt_quizId_studentId_number_key'),
         ('ContentProcessingJob_status_nextRetryAt_lockedAt_idx'),
         ('CourseResource_courseId_learningDay_idx'),
         ('CourseResource_learningModuleId_idx'),
         ('Quiz_lessonId_isPublished_archivedAt_idx')
),
indexes_checked AS (
  SELECT 'indexes', expected.name,
         EXISTS (
           SELECT 1 FROM pg_catalog.pg_index idx
           WHERE idx.indexrelid = to_regclass(format('public.%I', expected.name)) AND idx.indisvalid
         )
  FROM expected_indexes expected
),
expected_fk(table_name, column_name, target) AS (
  VALUES ('CourseModule', 'courseId', 'Course'),
         ('Lesson', 'moduleId', 'CourseModule'),
         ('TeachingFile', 'lessonId', 'Lesson'),
         ('CourseResource', 'learningModuleId', 'CourseModule'),
         ('ContentProcessingJob', 'lessonId', 'Lesson'),
         ('ContentProcessingJob', 'assessmentId', 'Quiz'),
         ('Quiz', 'lessonId', 'Lesson'),
         ('Question', 'quizId', 'Quiz'),
         ('QuizAttempt', 'quizId', 'Quiz'),
         ('QuizAttempt', 'studentId', 'Student'),
         ('QuizAnswer', 'attemptId', 'QuizAttempt'),
         ('Enrollment', 'courseId', 'Course'),
         ('Enrollment', 'studentId', 'Student'),
         ('EnrollmentLessonOverride', 'enrollmentId', 'Enrollment'),
         ('EnrollmentLessonOverride', 'lessonId', 'Lesson'),
         ('DayLearningRecord', 'studentId', 'Student'),
         ('DayLearningRecord', 'lessonId', 'Lesson'),
         ('LessonProgress', 'lessonId', 'Lesson'),
         ('LessonReading', 'lessonId', 'Lesson'),
         ('VideoProgress', 'lessonId', 'Lesson')
),
relations_checked AS (
  SELECT 'foreign keys', expected.table_name || '.' || expected.column_name || ' -> ' || expected.target,
         EXISTS (
           SELECT 1 FROM pg_catalog.pg_constraint relation
           JOIN pg_catalog.pg_attribute attribute ON attribute.attrelid = relation.conrelid
             AND relation.conkey = ARRAY[attribute.attnum]
           WHERE relation.contype = 'f' AND relation.convalidated
             AND relation.conrelid = to_regclass(format('public.%I', expected.table_name))
             AND relation.confrelid = to_regclass(format('public.%I', expected.target))
             AND attribute.attname = expected.column_name
         )
  FROM expected_fk expected
),
checks AS (
  SELECT * FROM columns_checked UNION ALL SELECT * FROM indexes_checked UNION ALL SELECT * FROM relations_checked
)
SELECT kind, count(*) AS checked,
       coalesce(array_agg(object_name ORDER BY object_name) FILTER (WHERE NOT present), ARRAY[]::text[]) AS missing
FROM checks
GROUP BY kind
ORDER BY kind;

COMMIT;
