import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../utils/httpError.js";

type SlotMutation =
  | { selectedCourseId: string }
  | { selectedCourseId: null; status: "OPEN" | "DISMISSED" };

const rankTerm = (termKey: string) => {
  const match = /^(winter|spring|fall)-(\d{4})$/.exec(termKey);
  return match ? Number(match[2]) * 3 + ({ winter: 0, spring: 1, fall: 2 }[match[1]!]!) : Number.NaN;
};

function catalogTermKey(term: { code: string; name: string; startsOn: Date }) {
  const text = `${term.code} ${term.name}`.toLowerCase();
  const match = /(fall|winter|spring)[\s_-]*(\d{4})|(\d{4})[\s_-]*(fall|winter|spring)/.exec(text);
  if (match) return `${match[1] ?? match[4]}-${match[2] ?? match[3]}`;
  const month = term.startsOn.getUTCMonth();
  return `${month < 4 ? "winter" : month < 8 ? "spring" : "fall"}-${term.startsOn.getUTCFullYear()}`;
}

type SchedulableTerm = { key: string; startsOn: Date };

/**
 * The planner stores terms as winter/spring/fall keys even when the catalog
 * has not imported an academic calendar. Use the plan's explicit range as a
 * scheduling calendar in that case, rather than making every slot unselectable.
 */
function planRangeTerms(startTerm: string | null, endTerm: string | null): SchedulableTerm[] {
  if (!startTerm || !endTerm) return [];
  const start = rankTerm(startTerm);
  const end = rankTerm(endTerm);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return [];

  const seasons = ["winter", "spring", "fall"] as const;
  const months = [0, 4, 8];
  const terms: SchedulableTerm[] = [];
  for (let rank = start; rank <= end; rank++) {
    const seasonIndex = rank % seasons.length;
    const year = Math.floor(rank / seasons.length);
    terms.push({
      key: `${seasons[seasonIndex]}-${year}`,
      startsOn: new Date(Date.UTC(year, months[seasonIndex], 1)),
    });
  }
  return terms;
}

function selectedPrograms(plan: { programId: string; programs: Prisma.JsonValue | null }) {
  if (plan.programs === null) return [{ programId: plan.programId, role: "MAJOR" as const }];
  if (!Array.isArray(plan.programs)) throw new HttpError(400, "The plan has invalid program selections.");
  const programs = plan.programs.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.programId !== "string"
      || (value.role !== "MAJOR" && value.role !== "MINOR" && value.role !== "CERTIFICATE")) {
      throw new HttpError(400, "The plan has invalid program selections.");
    }
    return { programId: value.programId, role: value.role as "MAJOR" | "MINOR" | "CERTIFICATE" };
  });
  if (!programs.length) throw new HttpError(400, "The plan has invalid program selections.");
  return programs;
}

function assertTermBoundary(termKey: string, startTerm: string | null, endTerm: string | null) {
  if (!termKey) return;
  const term = rankTerm(termKey);
  if (!Number.isFinite(term)
    || (startTerm && term < rankTerm(startTerm))
    || (endTerm && term > rankTerm(endTerm))) {
    throw new HttpError(409, "The selected course cannot be scheduled outside this plan's semester range.");
  }
}

/** Update one requirement choice without replacing the plan workspace snapshot. */
export async function mutateRequirementSlot(
  planId: string,
  userId: string,
  slotId: string,
  mutation: SlotMutation,
) {
  return prisma.$transaction(async (tx) => {
    const plan = await tx.degreePlan.findFirst({
      where: { id: planId, userId },
      select: {
        id: true, programId: true, programs: true, startTerm: true, endTerm: true,
        courses: { select: { courseId: true, sequence: true, termKey: true, course: { select: { credits: true } } } },
      },
    });
    if (!plan) throw new HttpError(404, "The requested record was not found.");

    const slot = await tx.planRequirementSlot.findFirst({
      where: { id: slotId, planId },
      include: { requirement: true },
    });
    if (!slot) throw new HttpError(404, "The requested record was not found.");

    const selections = selectedPrograms(plan);
    const catalogPrograms = await tx.degreeProgram.findMany({
      where: { id: { in: selections.map((selection) => selection.programId) } },
      select: { id: true, universityId: true, generalEducationProgramId: true },
    });
    if (catalogPrograms.length !== selections.length) throw new HttpError(400, "A selected program no longer exists in the catalog.");
    const majorId = selections.find((selection) => selection.role === "MAJOR")?.programId.toLowerCase();
    const major = catalogPrograms.find((program) => program.id.toLowerCase() === majorId);
    const programIds = new Set(catalogPrograms.map((program) => program.id.toLowerCase()));
    if (major?.generalEducationProgramId) programIds.add(major.generalEducationProgramId.toLowerCase());
    if (!programIds.has(slot.requirement.programId.toLowerCase())) {
      throw new HttpError(409, "This requirement slot is no longer part of the selected programs.");
    }

    if (mutation.selectedCourseId === null) {
      await tx.planRequirementSlotCourse.deleteMany({ where: { slotId } });
      const updated = await tx.planRequirementSlot.update({
        where: { id: slotId },
        data: { selectedCourseId: null, status: mutation.status },
        include: { requirement: true, selectedCourse: true, courseLinks: { include: { course: true } } },
      });
      return { slot: updated, plannedCourse: null };
    }

    const groups = await tx.requirementGroup.findMany({
      where: { programId: { in: [...programIds] } },
      select: {
        id: true, parentId: true,
        courses: { select: { courseId: true, creditsOverride: true, course: { select: { id: true, credits: true, active: true } } } },
      },
    });
    const children = new Map<string, string[]>();
    for (const group of groups) {
      if (!group.parentId) continue;
      const siblings = children.get(group.parentId) ?? [];
      siblings.push(group.id);
      children.set(group.parentId, siblings);
    }
    const groupsById = new Map(groups.map((group) => [group.id, group]));
    const eligibleGroups = new Set<string>();
    const visit = (id: string) => {
      if (eligibleGroups.has(id)) return;
      eligibleGroups.add(id);
      (children.get(id) ?? []).forEach(visit);
    };
    visit(slot.requirementId);
    const candidate = [...eligibleGroups]
      .flatMap((id) => groupsById.get(id)?.courses ?? [])
      .find((link) => link.courseId === mutation.selectedCourseId);
    if (!candidate || !candidate.course.active) {
      throw new HttpError(400, "The selected course is not eligible for this requirement slot.");
    }

    const existing = plan.courses.find((course) => course.courseId === candidate.courseId);
    const majorCatalog = catalogPrograms.find((program) => program.id.toLowerCase() === majorId);
    if (!majorCatalog) throw new HttpError(400, "The plan has no valid major program.");
    const [terms, prerequisites, completed, transfers] = await Promise.all([
      tx.academicTerm.findMany({
        where: { universityId: majorCatalog.universityId },
        select: { code: true, name: true, startsOn: true },
        orderBy: { startsOn: "asc" },
      }) ?? [],
      tx.coursePrerequisite.findMany({
        where: { courseId: candidate.courseId },
        select: { prerequisiteCourseId: true, type: true, groupNumber: true, isAlternative: true },
      }) ?? [],
      tx.completedCourse.findMany({ where: { userId }, select: { courseId: true } }) ?? [],
      tx.transferCourse.findMany({ where: { userId }, select: { courseId: true } }) ?? [],
    ]);
    const catalogTerms = terms
      .map((term) => ({ key: catalogTermKey(term), startsOn: term.startsOn }))
      .filter((term) => Number.isFinite(rankTerm(term.key)))
      .sort((left, right) => +left.startsOn - +right.startsOn || left.key.localeCompare(right.key))
      .filter((term) => (!plan.startTerm || rankTerm(term.key) >= rankTerm(plan.startTerm))
        && (!plan.endTerm || rankTerm(term.key) <= rankTerm(plan.endTerm)));
    const validTerms = catalogTerms.length
      ? catalogTerms
      : planRangeTerms(plan.startTerm, plan.endTerm);
    const termIndexes = new Map(validTerms.map((term, index) => [term.key, index]));
    const existingTermKey = existing?.termKey ?? "";
    if (existing && existingTermKey) assertTermBoundary(existingTermKey, plan.startTerm, plan.endTerm);
    const satisfiedBefore = new Set([...completed, ...transfers].map((course) => course.courseId));
    const plannedTerms = new Map(plan.courses.map((course) => [course.courseId, course.termKey]));
    const prerequisiteGroups = new Map<string, typeof prerequisites>();
    for (const prerequisite of prerequisites) {
      const groupKey = `${prerequisite.type}:${prerequisite.groupNumber}`;
      const group = prerequisiteGroups.get(groupKey) ?? [];
      group.push(prerequisite);
      prerequisiteGroups.set(groupKey, group);
    }
    let earliestTermIndex = 0;
    for (const group of prerequisiteGroups.values()) {
      const alternatives = group.some((prerequisite) => prerequisite.isAlternative);
      const prerequisiteIndexes = group.map((prerequisite) => {
        if (satisfiedBefore.has(prerequisite.prerequisiteCourseId)) return -1;
        const termKey = plannedTerms.get(prerequisite.prerequisiteCourseId);
        const termIndex = termKey ? termIndexes.get(termKey) : undefined;
        if (termIndex === undefined) return undefined;
        return prerequisite.type === "COREQUISITE" ? termIndex : termIndex + 1;
      });
      const requiredIndex = alternatives
        ? prerequisiteIndexes.filter((index): index is number => index !== undefined).sort((left, right) => left - right)[0]
        : prerequisiteIndexes.every((index) => index !== undefined)
          ? Math.max(...(prerequisiteIndexes as number[]))
          : undefined;
      if (requiredIndex === undefined) {
        throw new HttpError(409, "The selected course has an unmet prerequisite or corequisite for its assigned semester.");
      }
      earliestTermIndex = Math.max(earliestTermIndex, requiredIndex);
    }

    let termKey = existingTermKey;
    if (!existing) {
      const loads = validTerms.map((term) => plan.courses
        .filter((course) => course.termKey === term.key)
        .reduce((sum, course) => sum + course.course.credits, 0));
      const credits = candidate.creditsOverride ?? candidate.course.credits;
      const eligible = loads.map((load, index) => ({ load, index }))
        .filter(({ load, index }) => index >= earliestTermIndex && load + credits <= 18);
      const preferred = eligible.find(({ load }) => load + credits >= 12 && load + credits <= 15);
      const placement = preferred ?? eligible[0];
      if (!placement) {
        throw new HttpError(409, "No valid semester can fit the selected course after its prerequisites without exceeding 18 credits.");
      }
      termKey = validTerms[placement.index]!.key;
    }
    const selectedTermIndex = termIndexes.get(termKey);
    if (selectedTermIndex === undefined || selectedTermIndex < earliestTermIndex) {
      throw new HttpError(409, "The selected course cannot be placed after its prerequisites within this plan's semester range.");
    }

    let plannedCourse = existing;
    if (!plannedCourse) {
      plannedCourse = await tx.plannedCourse.create({
        data: {
          planId,
          courseId: candidate.courseId,
          termKey,
          sequence: Math.max(-1, ...plan.courses.map((course) => course.sequence)) + 1,
        },
        select: { id: true, planId: true, courseId: true, termKey: true, sequence: true, notes: true, course: true },
      });
    } else {
      plannedCourse = await tx.plannedCourse.findUniqueOrThrow({
        where: { planId_courseId: { planId, courseId: candidate.courseId } },
        select: { id: true, planId: true, courseId: true, termKey: true, sequence: true, notes: true, course: true },
      });
    }
    await tx.planRequirementSlotCourse.deleteMany({ where: { slotId } });
    await tx.planRequirementSlotCourse.createMany({ data: [{ slotId, courseId: candidate.courseId }], skipDuplicates: true });
    const updated = await tx.planRequirementSlot.update({
      where: { id: slotId },
      data: { selectedCourseId: candidate.courseId, status: "SELECTED", termKey },
      include: { requirement: true, selectedCourse: true, courseLinks: { include: { course: true } } },
    });
    return { slot: updated, plannedCourse };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
