-- Additive only: every existing planned course starts as PLANNED.
CREATE TYPE "PlannedCourseStatus" AS ENUM ('PLANNED', 'IN_PROGRESS', 'COMPLETED');

ALTER TABLE "PlannedCourse" ADD COLUMN "status" "PlannedCourseStatus" NOT NULL DEFAULT 'PLANNED';
