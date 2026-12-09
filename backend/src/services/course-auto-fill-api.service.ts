import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../utils/httpError.js";
import {
  resolveCourseAutoFill,
  type AutoFillProgram,
  type AutoFillProposal,
  type RequirementNode,
} from "./course-auto-fill.service.js";
import {
  scheduleCourseAutoFill,
  type PrerequisiteEdge,
} from "./course-auto-fill-scheduler.service.js";
import { planInclude, workspaceResponse } from "./plan-workspace.service.js";

type DatabaseClient = Prisma.TransactionClient | typeof prisma;
type PlanProgramSelection = { programId: string; role: "MAJOR" | "MINOR" | "CERTIFICATE" };
export type StaleRequirementSlot = {
  id: string;
  requirementId: string;
  sequence: number;
  requirementName: string;
  programId: string;
  status: "OPEN" | "SELECTED" | "DISMISSED";
};
export type CourseAutoFillProposal = AutoFillProposal & { staleSlots: StaleRequirementSlot[]; version: string };

function catalogTermKey(term: { code: string; name: string; startsOn: Date }) {
  const text = `${term.code} ${term.name}`.toLowerCase();
  const match = /(fall|winter|spring)[\s_-]*(\d{4})|(\d{4})[\s_-]*(fall|winter|spring)/.exec(text);
  if (match) return `${match[1] ?? match[4]}-${match[2] ?? match[3]}`;
  const month = term.startsOn.getUTCMonth();
  return `${month < 4 ? "winter" : month < 8 ? "spring" : "fall"}-${term.startsOn.getUTCFullYear()}`;
}

function planRangeTerms(startTerm: string | null, endTerm: string | null) {
  const rank = (term: string) => {
    const match = /^(winter|spring|fall)-(\d{4})$/.exec(term);
    return match ? Number(match[2]) * 3 + ({ winter: 0, spring: 1, fall: 2 }[match[1]!]!) : Number.NaN;
  };
  if (!startTerm || !endTerm) return [];
  const start = rank(startTerm);
  const end = rank(endTerm);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return [];
  const seasons = ["winter", "spring", "fall"] as const;
  const months = [0, 4, 8];
  return Array.from({ length: end - start + 1 }, (_, offset) => {
    const value = start + offset;
    const seasonIndex = value % 3;
    const year = Math.floor(value / 3);
    return { key: `${seasons[seasonIndex]}-${year}`, startsOn: new Date(Date.UTC(year, months[seasonIndex], 1)) };
  });
}

async function loadPrerequisites(db: DatabaseClient, courseIds: readonly string[]): Promise<PrerequisiteEdge[]> {
  const seen = new Set<string>();
  let frontier = [...new Set(courseIds)];
  const edges: PrerequisiteEdge[] = [];
  while (frontier.length) {
    const batch = frontier.filter((id) => !seen.has(id.toLowerCase()));
    batch.forEach((id) => seen.add(id.toLowerCase()));
    if (!batch.length) break;
    const found = await db.coursePrerequisite.findMany({
      where: { courseId: { in: batch } },
      select: {
        courseId: true, type: true, groupNumber: true, isAlternative: true,
        prerequisiteCourse: { select: { id: true, code: true, title: true, credits: true, active: true } },
      },
    }) ?? [];
    edges.push(...found);
    frontier = found.map((edge) => edge.prerequisiteCourse.id);
  }
  return edges;
}

function planPrograms(plan: { programId: string; programs: Prisma.JsonValue | null }): PlanProgramSelection[] {
  // Plans created before workspace snapshots only have programId. Keep those
  // plans usable rather than requiring a migration before previewing.
  if (plan.programs === null) return [{ programId: plan.programId, role: "MAJOR" }];
  if (!Array.isArray(plan.programs)) throw new HttpError(400, "The plan has invalid program selections.");
  const selections = plan.programs.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.programId !== "string"
      || (value.role !== "MAJOR" && value.role !== "MINOR" && value.role !== "CERTIFICATE")) {
      throw new HttpError(400, "The plan has invalid program selections.");
    }
    return { programId: value.programId, role: value.role as PlanProgramSelection["role"] };
  });
  if (!selections.length) throw new HttpError(400, "The plan has invalid program selections.");
  return selections;
}

type CatalogRequirementGroup = {
  id: string;
  programId: string;
  parentId: string | null;
  name: string;
  description: string | null;
  operator: "ALL" | "ANY";
  minCourses: number | null;
  maxCourses: number | null;
  minCredits: number | null;
  maxCredits: number | null;
  courses: { minGrade: string | null; creditsOverride: number | null; course: { id: string; code: string; title: string; credits: number; active: boolean } }[];
};

function requirementTrees(groups: CatalogRequirementGroup[]) {
  type Node = RequirementNode;
  const nodes = new Map<string, Node>();
  const rootsByProgram = new Map<string, Node[]>();
  for (const group of groups) {
    nodes.set(group.id, {
      id: group.id,
      programId: group.programId,
      name: group.name,
      description: group.description,
      operator: group.operator,
      minCourses: group.minCourses,
      maxCourses: group.maxCourses,
      minCredits: group.minCredits,
      maxCredits: group.maxCredits,
      courses: group.courses.map((link) => ({
        course: link.course,
        minGrade: link.minGrade,
        creditsOverride: link.creditsOverride,
      })),
      children: [],
    });
  }
  for (const group of groups) {
    const node = nodes.get(group.id)!;
    const parent = group.parentId ? nodes.get(group.parentId) : undefined;
    if (parent) parent.children.push(node);
    else {
      const roots = rootsByProgram.get(group.programId) ?? [];
      roots.push(node);
      rootsByProgram.set(group.programId, roots);
    }
  }
  return rootsByProgram;
}

async function loadProposal(db: DatabaseClient, planId: string, userId: string) {
  const plan = await db.degreePlan.findFirst({
    where: { id: planId, userId },
    select: {
      id: true,
      userId: true,
      programId: true,
      programs: true,
      startTerm: true,
      endTerm: true,
      planningSeasons: true,
      updatedAt: true,
      courses: { select: { courseId: true, sequence: true, termKey: true, course: { select: { credits: true } } } },
      requirementSlots: {
        select: {
          id: true, requirementId: true, sequence: true, status: true, selectedCourseId: true,
          requirement: { select: { name: true, programId: true } },
        },
      },
    },
  });
  if (!plan) throw new HttpError(404, "The requested record was not found.");

  const selections = planPrograms(plan);
  const catalogPrograms = await db.degreeProgram.findMany({
    where: { id: { in: selections.map((selection) => selection.programId) } },
    select: { id: true, universityId: true, degreeType: true, generalEducationProgramId: true },
  });
  if (catalogPrograms.length !== selections.length) {
    throw new HttpError(400, "A selected program no longer exists in the catalog.");
  }
  const catalogById = new Map(catalogPrograms.map((program) => [program.id.toLowerCase(), program]));
  const programs: AutoFillProgram[] = selections.map((selection) => {
    const catalog = catalogById.get(selection.programId.toLowerCase());
    if (!catalog) throw new HttpError(400, "A selected program no longer exists in the catalog.");
    return { id: catalog.id, role: selection.role, degreeType: catalog.degreeType, generalEducationProgramId: catalog.generalEducationProgramId };
  });
  const major = programs.find((program) => program.role === "MAJOR");
  const programIds = [...new Set([
    ...programs.map((program) => program.id),
    ...(major?.generalEducationProgramId ? [major.generalEducationProgramId] : []),
  ])];
  const groups = await db.requirementGroup.findMany({
    where: { programId: { in: programIds } },
    orderBy: [{ programId: "asc" }, { sequence: "asc" }, { id: "asc" }],
    select: {
      id: true, programId: true, parentId: true, name: true, description: true, operator: true,
      minCourses: true, maxCourses: true, minCredits: true, maxCredits: true,
      courses: {
        orderBy: [{ sequence: "asc" }, { id: "asc" }],
        select: {
          minGrade: true, creditsOverride: true,
          course: { select: { id: true, code: true, title: true, credits: true, active: true } },
        },
      },
    },
  });
  const trees = requirementTrees(groups);
  // Empty catalog programs are valid and resolve to an empty proposal; absent
  // map entries are reserved for an actual catalog-loading failure.
  for (const programId of programIds) if (!trees.has(programId)) trees.set(programId, []);
  const resolved = resolveCourseAutoFill({
    programs,
    requirementTrees: trees,
    existingCourseIds: plan.courses.map((course) => course.courseId),
    existingSlots: plan.requirementSlots,
  });
  const majorCatalog = catalogPrograms.find((program) => program.id.toLowerCase() === major!.id.toLowerCase())!;
  const [terms, completed, transfers, prerequisiteEdges] = await Promise.all([
    db.academicTerm.findMany({
      where: { universityId: majorCatalog.universityId },
      select: { code: true, name: true, startsOn: true },
      orderBy: { startsOn: "asc" },
    }) ?? [],
    db.completedCourse.findMany({ where: { userId }, select: { courseId: true } }) ?? [],
    db.transferCourse.findMany({ where: { userId }, select: { courseId: true } }) ?? [],
    loadPrerequisites(db, resolved.requiredCourses.map((item) => item.course.id)),
  ]);
  const proposal = scheduleCourseAutoFill({
    proposal: resolved,
    terms: terms.length
      ? terms.map((term) => ({ key: catalogTermKey(term), startsOn: term.startsOn }))
      : planRangeTerms(plan.startTerm, plan.endTerm),
    startTerm: plan.startTerm,
    endTerm: plan.endTerm,
    planningSeasons: plan.planningSeasons as ("winter" | "spring" | "fall")[],
    existingCourses: plan.courses.map((course) => ({
      courseId: course.courseId, credits: course.course?.credits ?? 0, termKey: course.termKey,
    })),
    completedCourseIds: [...completed.map((course) => course.courseId), ...transfers.map((course) => course.courseId)],
    prerequisiteEdges,
  });
  // Slots deliberately remain persisted when a program changes. They may
  // represent a selected course or an advising decision, so silently deleting
  // them would lose student work. Instead, report slots outside the active
  // major/minor/certificate/GE set for explicit review in the next preview.
  const activeProgramIds = new Set(programIds.map((id) => id.toLowerCase()));
  const staleSlots: StaleRequirementSlot[] = plan.requirementSlots
    .filter((slot) => !activeProgramIds.has(slot.requirement.programId.toLowerCase()))
    .map((slot) => ({
      id: slot.id,
      requirementId: slot.requirementId,
      sequence: slot.sequence,
      requirementName: slot.requirement.name,
      programId: slot.requirement.programId,
      status: slot.status,
    }));
  return {
    plan,
    // Older test fixtures and legacy adapters may omit updatedAt. Production
    // Prisma rows always provide it; an empty value simply disables the
    // optional optimistic-concurrency token for that legacy response.
    proposal: { ...proposal, staleSlots, version: plan.updatedAt?.toISOString() ?? "" },
    prerequisiteEdges,
    completedCourseIds: [...completed.map((course) => course.courseId), ...transfers.map((course) => course.courseId)],
  };
}

export async function previewCourseAutoFill(planId: string, userId: string): Promise<CourseAutoFillProposal> {
  return (await loadProposal(prisma, planId, userId)).proposal;
}

export async function applyCourseAutoFill(planId: string, userId: string, expectedVersion?: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const { plan, proposal, prerequisiteEdges, completedCourseIds } = await loadProposal(tx, planId, userId);
        if (expectedVersion && proposal.version !== expectedVersion) {
          throw new HttpError(409, "This plan changed after the auto-fill preview. Review the new preview before applying it.");
        }
        const nextSequence = Math.max(-1, ...plan.courses.map((course) => course.sequence)) + 1;
        if (proposal.requiredCourses.length) {
          await tx.plannedCourse.createMany({
            data: proposal.requiredCourses.map((item, index) => ({
              planId,
              courseId: item.course.id,
              sequence: nextSequence + index,
              termKey: item.termKey ?? "",
            })),
            skipDuplicates: true,
          });
        }
        if (proposal.slots.length) {
          await tx.planRequirementSlot.createMany({
            data: proposal.slots.map((slot) => ({
              planId,
              requirementId: slot.requirementId,
              sequence: slot.sequence,
              status: "OPEN" as const,
              source: "AUTO_FILL" as const,
              termKey: slot.termKey ?? "",
            })),
            skipDuplicates: true,
          });
        }
        const generatedCourseIds = new Set(proposal.requiredCourses.map((item) => item.course.id));
        const satisfiedCourseIds = new Set([
          ...completedCourseIds,
          ...plan.courses.filter((course) => Boolean(course.termKey)).map((course) => course.courseId),
          ...proposal.requiredCourses.filter((course) => Boolean(course.termKey)).map((course) => course.course.id),
        ]);
        const dependencyRows = prerequisiteEdges
          .filter((edge) => generatedCourseIds.has(edge.courseId))
          .map((edge) => ({
            planId,
            courseId: edge.courseId,
            prerequisiteCourseId: edge.prerequisiteCourse.id,
            type: edge.type,
            status: satisfiedCourseIds.has(edge.prerequisiteCourse.id) ? "SATISFIED" as const : "UNRESOLVED" as const,
            message: satisfiedCourseIds.has(edge.prerequisiteCourse.id) ? null : "Awaiting prerequisite scheduling.",
          }));
        if (dependencyRows.length) await tx.planCourseDependency.createMany({ data: dependencyRows, skipDuplicates: true });
        // Relation writes do not reliably advance DegreePlan.updatedAt. Bump
        // it explicitly so a preview token also protects concurrent applies.
        await tx.degreePlan.update({ where: { id: planId }, data: { updatedAt: new Date() } });
        const updated = await tx.degreePlan.findUniqueOrThrow({ where: { id: planId }, include: planInclude });
        return { plan: workspaceResponse(updated), proposal };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (attempt < 2 && typeof error === "object" && error !== null && "code" in error && error.code === "P2034") continue;
      throw error;
    }
  }
}
