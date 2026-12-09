import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import type { PlanWorkspace } from "../schemas/plan-workspace.schemas.js";
import { HttpError } from "../utils/httpError.js";

export const planInclude = {
  program: true,
  courses: {
    orderBy: [{ sequence: "asc" }, { id: "asc" }],
    include: { course: true, term: true },
  },
  requirementSlots: {
    orderBy: [{ sequence: "asc" }, { id: "asc" }],
    include: {
      requirement: true,
      selectedCourse: true,
      courseLinks: { include: { course: true } },
    },
  },
} satisfies Prisma.DegreePlanInclude;

/** Preserve the legacy term fields and expose the frontend's date alias. */
export function workspaceResponse<T extends { courses?: { term?: { startsOn: Date } | null }[] }>(plan: T) {
  return {
    ...plan,
    ...(plan.courses ? {
      courses: plan.courses.map((entry) => ({
        ...entry,
        term: entry.term ? { ...entry.term, startDate: entry.term.startsOn } : null,
      })),
    } : {}),
  };
}

function legacyTermKey(name: string | undefined) {
  const match = name?.match(/\b(fall|winter|spring)\s+(\d{4})\b/i);
  return match ? `${match[1]!.toLowerCase()}-${match[2]}` : "";
}

type WorkspaceRequirementSlot = NonNullable<PlanWorkspace["requirementSlots"]>[number];

function slotKey(slot: Pick<WorkspaceRequirementSlot, "requirementId" | "sequence">) {
  return `${slot.requirementId.toLowerCase()}:${slot.sequence}`;
}

async function validateWorkspaceSlots(
  tx: Prisma.TransactionClient,
  snapshot: PlanWorkspace,
  catalogPrograms: { id: string; generalEducationProgramId: string | null }[],
) {
  const slots = snapshot.requirementSlots;
  if (!slots?.length) return;

  const eligibleProgramIds = new Set(catalogPrograms.map((program) => program.id.toLowerCase()));
  const majorId = snapshot.programs.find((program) => program.role === "MAJOR")!.programId.toLowerCase();
  const generalEducationProgramId = catalogPrograms.find((program) =>
    program.id.toLowerCase() === majorId,
  )?.generalEducationProgramId;
  if (generalEducationProgramId) eligibleProgramIds.add(generalEducationProgramId.toLowerCase());

  const requirementIds = [...new Set(slots.map((slot) => slot.requirementId))];
  const requirements = await tx.requirementGroup.findMany({
    where: { id: { in: requirementIds } },
    select: { id: true, programId: true },
  });
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id.toLowerCase(), requirement]));
  for (const slot of slots) {
    const requirement = requirementsById.get(slot.requirementId.toLowerCase());
    if (!requirement || !eligibleProgramIds.has(requirement.programId.toLowerCase())) {
      throw new HttpError(400, "A requirement slot must belong to a selected program or its general education program.");
    }
  }
}

async function saveRequirementSlots(
  tx: Prisma.TransactionClient,
  planId: string,
  slots: WorkspaceRequirementSlot[],
) {
  const existing = await tx.planRequirementSlot.findMany({
    where: { planId },
    select: { id: true, requirementId: true, sequence: true },
  });
  const existingByKey = new Map(existing.map((slot) => [slotKey(slot), slot]));
  const incomingKeys = new Set(slots.map(slotKey));
  const removedIds = existing
    .filter((slot) => !incomingKeys.has(slotKey(slot)))
    .map((slot) => slot.id);
  if (removedIds.length) {
    await tx.planRequirementSlot.deleteMany({ where: { id: { in: removedIds } } });
  }

  // Rebuild only coverage for slots that remain. Filtering by slot IDs keeps
  // this write on the slot primary key instead of joining every slot in a plan,
  // which can otherwise make an interactive serializable transaction time out.
  const retainedSlotIds = existing
    .filter((slot) => incomingKeys.has(slotKey(slot)))
    .map((slot) => slot.id);
  if (retainedSlotIds.length) {
    await tx.planRequirementSlotCourse.deleteMany({ where: { slotId: { in: retainedSlotIds } } });
  }
  const selectedLinks: { slotId: string; courseId: string }[] = [];
  for (const slot of slots) {
    const data = {
      requirementId: slot.requirementId,
      sequence: slot.sequence,
      selectedCourseId: slot.selectedCourseId,
      status: slot.status,
      source: slot.source,
      termKey: slot.termKey,
      notes: slot.notes ?? null,
    };
    const current = existingByKey.get(slotKey(slot));
    const saved = current
      ? await tx.planRequirementSlot.update({ where: { id: current.id }, data })
      : await tx.planRequirementSlot.create({ data: { ...data, planId } });
    if (slot.selectedCourseId) selectedLinks.push({ slotId: saved.id, courseId: slot.selectedCourseId });
  }
  if (selectedLinks.length) {
    await tx.planRequirementSlotCourse.createMany({ data: selectedLinks });
  }
}

export async function savePlanWorkspace(id: string, userId: string, snapshot: PlanWorkspace) {
  // Serializable isolation prevents concurrent replacements from mixing courses.
  // Retry PostgreSQL serialization conflicts; never retry validation/uniqueness errors.
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        // Look up by ID alone: a plan owned by someone else is NOT a create candidate.
        const existing = await tx.degreePlan.findUnique({ where: { id } });
        if (existing && existing.userId !== userId) {
          throw new HttpError(404, "The requested record was not found.");
        }

        const catalogPrograms = await tx.degreeProgram.findMany({
          where: { id: { in: snapshot.programs.map((program) => program.programId) } },
          select: { id: true, degreeType: true, generalEducationProgramId: true },
        });
        const degreeTypes = new Map(catalogPrograms.map((program) => [program.id.toLowerCase(), program.degreeType]));
        for (const program of snapshot.programs) {
          const degreeType = degreeTypes.get(program.programId.toLowerCase());
          if (!degreeType) throw new HttpError(400, "A referenced program does not exist.");
          const validRole = program.role === "MAJOR"
            ? ["ASSOCIATE", "BACHELOR", "MASTER", "DOCTORATE"].includes(degreeType)
            : degreeType === program.role;
          if (!validRole) throw new HttpError(400, "Program role does not match its catalog degree type.");
        }

        await validateWorkspaceSlots(tx, snapshot, catalogPrograms);
        const { courses, requirementSlots, dashboardLayout, ...fields } = snapshot;
        const data = { ...fields, dashboardLayout: dashboardLayout === null ? Prisma.JsonNull : dashboardLayout };
        if (existing) {
          await tx.degreePlan.update({ where: { id, userId }, data });
        } else {
          await tx.degreePlan.create({ data: { ...data, id, userId } });
        }
        const previousCourses = await tx.plannedCourse.findMany({
          where: { planId: id },
          include: { term: true },
        });
        const previousById = new Map(previousCourses.map((course) => [course.courseId.toLowerCase(), course]));
        await tx.plannedCourse.deleteMany({
          where: { planId: id, courseId: { notIn: courses.map((course) => course.courseId) } },
        });
        const additions: Prisma.PlannedCourseCreateManyInput[] = [];
        for (const [sequence, course] of courses.entries()) {
          const previous = previousById.get(course.courseId.toLowerCase());
          if (previous) {
            const previousTermKey = previous.termKey ?? legacyTermKey(previous.term?.name);
            await tx.plannedCourse.update({
              where: { planId_courseId: { planId: id, courseId: course.courseId } },
              data: {
                sequence,
                termKey: course.termKey,
                // Clients that predate course statuses omit it; keep the saved value.
                ...(course.status ? { status: course.status } : {}),
                ...(previousTermKey !== course.termKey ? { termId: null } : {}),
              },
            });
          } else {
            additions.push({ ...course, planId: id, sequence });
          }
        }
        if (additions.length) {
          await tx.plannedCourse.createMany({
            data: additions,
          });
        }
        // Omission is intentional compatibility behavior for clients that predate slots.
        if (requirementSlots !== undefined) {
          await saveRequirementSlots(tx, id, requirementSlots);
        }
        // Read inside the same transaction so the response matches the committed snapshot.
        const plan = await tx.degreePlan.findUniqueOrThrow({ where: { id }, include: planInclude });
        return workspaceResponse(plan);
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        // A selection writes both the planned course and its slot coverage.
        // Allow normal database lock waits instead of Prisma's short default.
        maxWait: 10_000,
        timeout: 30_000,
      });
    } catch (error) {
      if (attempt < 2 && typeof error === "object" && error !== null && "code" in error && error.code === "P2034") continue;
      throw error;
    }
  }
}
