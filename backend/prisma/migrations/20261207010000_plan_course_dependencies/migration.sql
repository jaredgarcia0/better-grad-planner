CREATE TYPE "PlanDependencyStatus" AS ENUM ('UNRESOLVED', 'SATISFIED', 'CONFLICT');

CREATE TABLE "PlanCourseDependency" (
    "id" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "courseId" UUID NOT NULL,
    "prerequisiteCourseId" UUID NOT NULL,
    "type" "PrerequisiteType" NOT NULL,
    "status" "PlanDependencyStatus" NOT NULL DEFAULT 'UNRESOLVED',
    "message" TEXT,
    CONSTRAINT "PlanCourseDependency_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlanCourseDependency_planId_courseId_prerequisiteCourseId_type_key"
ON "PlanCourseDependency"("planId", "courseId", "prerequisiteCourseId", "type");
CREATE INDEX "PlanCourseDependency_planId_status_idx" ON "PlanCourseDependency"("planId", "status");

ALTER TABLE "PlanCourseDependency"
ADD CONSTRAINT "PlanCourseDependency_planId_fkey"
FOREIGN KEY ("planId") REFERENCES "DegreePlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlanCourseDependency"
ADD CONSTRAINT "PlanCourseDependency_courseId_fkey"
FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlanCourseDependency"
ADD CONSTRAINT "PlanCourseDependency_prerequisiteCourseId_fkey"
FOREIGN KEY ("prerequisiteCourseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
