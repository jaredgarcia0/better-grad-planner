-- Persist unresolved requirement choices separately from real planned courses.
CREATE TYPE "RequirementSlotStatus" AS ENUM ('OPEN', 'SELECTED', 'DISMISSED');
CREATE TYPE "RequirementSlotSource" AS ENUM ('AUTO_FILL', 'MANUAL');

CREATE TABLE "PlanRequirementSlot" (
    "id" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "requirementId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "selectedCourseId" UUID,
    "status" "RequirementSlotStatus" NOT NULL DEFAULT 'OPEN',
    "source" "RequirementSlotSource" NOT NULL DEFAULT 'AUTO_FILL',
    "termKey" TEXT,
    "notes" TEXT,

    CONSTRAINT "PlanRequirementSlot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PlanRequirementSlotCourse" (
    "slotId" UUID NOT NULL,
    "courseId" UUID NOT NULL,

    CONSTRAINT "PlanRequirementSlotCourse_pkey" PRIMARY KEY ("slotId", "courseId")
);

CREATE UNIQUE INDEX "PlanRequirementSlot_planId_requirementId_sequence_key"
ON "PlanRequirementSlot"("planId", "requirementId", "sequence");
CREATE INDEX "PlanRequirementSlot_planId_status_idx"
ON "PlanRequirementSlot"("planId", "status");
CREATE INDEX "PlanRequirementSlot_planId_termKey_idx"
ON "PlanRequirementSlot"("planId", "termKey");
CREATE INDEX "PlanRequirementSlot_selectedCourseId_idx"
ON "PlanRequirementSlot"("selectedCourseId");
CREATE INDEX "PlanRequirementSlotCourse_courseId_idx"
ON "PlanRequirementSlotCourse"("courseId");

ALTER TABLE "PlanRequirementSlot"
ADD CONSTRAINT "PlanRequirementSlot_planId_fkey"
FOREIGN KEY ("planId") REFERENCES "DegreePlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlanRequirementSlot"
ADD CONSTRAINT "PlanRequirementSlot_requirementId_fkey"
FOREIGN KEY ("requirementId") REFERENCES "RequirementGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PlanRequirementSlot"
ADD CONSTRAINT "PlanRequirementSlot_selectedCourseId_fkey"
FOREIGN KEY ("selectedCourseId") REFERENCES "Course"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PlanRequirementSlotCourse"
ADD CONSTRAINT "PlanRequirementSlotCourse_slotId_fkey"
FOREIGN KEY ("slotId") REFERENCES "PlanRequirementSlot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlanRequirementSlotCourse"
ADD CONSTRAINT "PlanRequirementSlotCourse_courseId_fkey"
FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
