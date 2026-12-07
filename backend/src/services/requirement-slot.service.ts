import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../utils/httpError.js";

type SlotMutation =
  | { selectedCourseId: string }
  | { selectedCourseIds: string[]; selectedRequirementId?: string }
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

    if ("selectedCourseId" in mutation && mutation.selectedCourseId === null) {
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
        id: true, parentId: true, operator: true, minCourses: true, maxCourses: true,
        minCredits: true, maxCredits: true,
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
    const requestedCourseIds = "selectedCourseIds" in mutation
      ? [...new Set(mutation.selectedCourseIds)]
      : [mutation.selectedCourseId];
    const allEligibleCandidates = [...eligibleGroups]
      .flatMap((id) => groupsById.get(id)?.courses ?? []);
    const candidatesById = new Map(allEligibleCandidates.map((link) => [link.courseId, link]));
    const candidates = requestedCourseIds.map((courseId) => candidatesById.get(courseId));
    if (candidates.some((candidate) => !candidate?.course.active)) {
      throw new HttpError(400, "The selected course is not eligible for this requirement slot.");
    }
    const selectedCandidates = candidates as NonNullable<(typeof candidates)[number]>[];
    const requiredCourseIds = (groupId: string, visiting = new Set<string>()): Set<string> => {
      if (visiting.has(groupId)) return new Set();
      const next = new Set(visiting).add(groupId);
      const group = groupsById.get(groupId);
      const required = new Set((group?.courses ?? [])
        .filter((link) => link.course.active)
        .map((link) => link.courseId));
      for (const childId of children.get(groupId) ?? []) {
        if (groupsById.get(childId)?.operator !== "ALL") continue;
        requiredCourseIds(childId, next).forEach((courseId) => required.add(courseId));
      }
      return required;
    };
    let selectedBranchId: string | undefined;
    if ("selectedRequirementId" in mutation && mutation.selectedRequirementId) {
      const requested = new Set(requestedCourseIds);
      const branch = groupsById.get(mutation.selectedRequirementId);
      const required = requiredCourseIds(mutation.selectedRequirementId);
      if (!eligibleGroups.has(mutation.selectedRequirementId) || branch?.operator !== "ALL"
        || required.size !== requested.size || ![...required].every((courseId) => requested.has(courseId))) {
        throw new HttpError(400, "The selected courses do not form the complete requested ALL requirement branch.");
      }
      selectedBranchId = mutation.selectedRequirementId;
    } else if (requestedCourseIds.length > 1) {
      throw new HttpError(400, "Multiple courses require an explicit ALL requirement branch.");
    }
    const siblingSlots = await tx.planRequirementSlot.findMany({
      where: { planId, requirementId: slot.requirementId, NOT: { id: slotId } },
      select: { courseLinks: { select: { courseId: true, course: { select: { credits: true } } } } },
    }) ?? [];
    const siblingCourseIds = new Set(siblingSlots.flatMap((sibling) => sibling.courseLinks.map((link) => link.courseId)));
    if (requestedCourseIds.some((courseId) => siblingCourseIds.has(courseId))) {
      throw new HttpError(409, "Each course may only count once toward the same requirement.");
    }
    const totalCourseCount = siblingCourseIds.size + requestedCourseIds.length;
    if (slot.requirement.maxCourses != null && totalCourseCount > slot.requirement.maxCourses) {
      throw new HttpError(409, `This requirement allows at most ${slot.requirement.maxCourses} courses.`);
    }
    const allSelectedCourseIds = new Set([...siblingCourseIds, ...requestedCourseIds]);
    const totalCredits = [...allSelectedCourseIds].reduce((sum, courseId) => {
      const catalogLink = candidatesById.get(courseId);
      const siblingLink = siblingSlots.flatMap((sibling) => sibling.courseLinks).find((link) => link.courseId === courseId);
      return sum + (catalogLink?.creditsOverride ?? catalogLink?.course.credits ?? siblingLink?.course.credits ?? 0);
    }, 0);
    if (slot.requirement.maxCredits != null && totalCredits > slot.requirement.maxCredits) {
      throw new HttpError(409, `This selection exceeds the ${slot.requirement.maxCredits}-credit maximum.`);
    }

    const majorCatalog = catalogPrograms.find((program) => program.id.toLowerCase() === majorId);
    if (!majorCatalog) throw new HttpError(400, "The plan has no valid major program.");
    const [terms, prerequisites, completed, transfers] = await Promise.all([
      tx.academicTerm.findMany({
        where: { universityId: majorCatalog.universityId },
        select: { code: true, name: true, startsOn: true },
        orderBy: { startsOn: "asc" },
      }) ?? [],
      tx.coursePrerequisite.findMany({
        where: { courseId: { in: requestedCourseIds } },
        select: { courseId: true, prerequisiteCourseId: true, type: true, groupNumber: true, isAlternative: true },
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
    const satisfiedBefore = new Set([...completed, ...transfers].map((course) => course.courseId));
    const currentCourses = [...plan.courses];
    const plannedCourses = [];
    for (const candidate of selectedCandidates) {
      const existing = currentCourses.find((course) => course.courseId === candidate.courseId);
      const existingTermKey = existing?.termKey ?? "";
      if (existing && existingTermKey) assertTermBoundary(existingTermKey, plan.startTerm, plan.endTerm);
      const plannedTerms = new Map(currentCourses.map((course) => [course.courseId, course.termKey]));
      const candidatePrerequisites = prerequisites.filter((prerequisite) =>
        prerequisite.courseId === candidate.courseId
        || (requestedCourseIds.length === 1 && !("courseId" in prerequisite)),
      );
      const prerequisiteGroups = new Map<string, typeof candidatePrerequisites>();
      for (const prerequisite of candidatePrerequisites) {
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
          const prerequisiteTerm = plannedTerms.get(prerequisite.prerequisiteCourseId);
          const termIndex = prerequisiteTerm ? termIndexes.get(prerequisiteTerm) : undefined;
          if (termIndex === undefined) return undefined;
          return prerequisite.type === "COREQUISITE" ? termIndex : termIndex + 1;
        });
        const requiredIndex = alternatives
          ? prerequisiteIndexes.filter((index): index is number => index !== undefined).sort((left, right) => left - right)[0]
          : prerequisiteIndexes.every((index) => index !== undefined)
            ? Math.max(...(prerequisiteIndexes as number[]))
            : undefined;
        if (requiredIndex === undefined) {
          throw new HttpError(409, "A selected course has an unmet prerequisite or corequisite for its assigned semester.");
        }
        earliestTermIndex = Math.max(earliestTermIndex, requiredIndex);
      }

      let termKey = existingTermKey;
      if (!existing) {
        const loads = validTerms.map((term) => currentCourses
          .filter((course) => course.termKey === term.key)
          .reduce((sum, course) => sum + course.course.credits, 0));
        const credits = candidate.creditsOverride ?? candidate.course.credits;
        const eligible = loads.map((load, index) => ({ load, index }))
          .filter(({ load, index }) => index >= earliestTermIndex && load + credits <= 18);
        const preferred = eligible.find(({ load }) => load + credits >= 12 && load + credits <= 15);
        const placement = preferred ?? eligible[0];
        if (!placement) {
          throw new HttpError(409, "No valid semester can fit the selected courses after their prerequisites without exceeding 18 credits.");
        }
        termKey = validTerms[placement.index]!.key;
      }
      const selectedTermIndex = termIndexes.get(termKey);
      if (selectedTermIndex === undefined || selectedTermIndex < earliestTermIndex) {
        throw new HttpError(409, "A selected course cannot be placed after its prerequisites within this plan's semester range.");
      }

      let plannedCourse = existing;
      if (!plannedCourse) {
        plannedCourse = await tx.plannedCourse.create({
          data: {
            planId,
            courseId: candidate.courseId,
            termKey,
            sequence: Math.max(-1, ...currentCourses.map((course) => course.sequence)) + 1,
          },
          select: { id: true, planId: true, courseId: true, termKey: true, sequence: true, notes: true, course: true },
        });
        currentCourses.push({ courseId: candidate.courseId, sequence: plannedCourse.sequence, termKey, course: { credits: candidate.course.credits } });
      } else {
        plannedCourse = await tx.plannedCourse.findUniqueOrThrow({
          where: { planId_courseId: { planId, courseId: candidate.courseId } },
          select: { id: true, planId: true, courseId: true, termKey: true, sequence: true, notes: true, course: true },
        });
      }
      plannedCourses.push(plannedCourse);
    }
    await tx.planRequirementSlotCourse.deleteMany({ where: { slotId } });
    await tx.planRequirementSlotCourse.createMany({
      data: selectedCandidates.map((candidate) => ({ slotId, courseId: candidate.courseId })),
      skipDuplicates: true,
    });
    const updated = await tx.planRequirementSlot.update({
      where: { id: slotId },
      data: {
        selectedCourseId: selectedCandidates[0]!.courseId,
        status: "SELECTED",
        termKey: plannedCourses[0]?.termKey ?? slot.termKey,
      },
      include: { requirement: true, selectedCourse: true, courseLinks: { include: { course: true } } },
    });
    if (selectedBranchId) {
      const activeAnyIds: string[] = [];
      const collectActiveChoices = (groupId: string, requiredPath: boolean, visiting = new Set<string>()) => {
        if (visiting.has(groupId)) return;
        const next = new Set(visiting).add(groupId);
        const group = groupsById.get(groupId);
        if (!group) return;
        if (group.operator === "ANY") {
          if (requiredPath) activeAnyIds.push(groupId);
          for (const childId of children.get(groupId) ?? []) {
            collectActiveChoices(childId, requiredPath && groupsById.get(childId)?.operator === "ANY", next);
          }
        } else {
          for (const childId of children.get(groupId) ?? []) collectActiveChoices(childId, requiredPath, next);
        }
      };
      for (const childId of children.get(selectedBranchId) ?? []) collectActiveChoices(childId, true);

      if (activeAnyIds.length) {
        const existingNestedSlots = await tx.planRequirementSlot.findMany({
          where: { planId, requirementId: { in: activeAnyIds } },
          select: { requirementId: true, sequence: true },
        }) ?? [];
        const nestedSlotData: { planId: string; requirementId: string; sequence: number; status: "OPEN"; source: "AUTO_FILL"; termKey: string }[] = [];
        const descendantCandidates = (groupId: string, visiting = new Set<string>()): typeof allEligibleCandidates => {
          if (visiting.has(groupId)) return [];
          const next = new Set(visiting).add(groupId);
          return [
            ...(groupsById.get(groupId)?.courses ?? []),
            ...(children.get(groupId) ?? []).flatMap((childId) => descendantCandidates(childId, next)),
          ];
        };
        for (const requirementId of activeAnyIds) {
          const group = groupsById.get(requirementId)!;
          const available = [...new Map(descendantCandidates(requirementId)
            .filter((candidate) => candidate.course.active)
            .map((candidate) => [candidate.courseId, candidate])).values()];
          let requiredCount = group.minCourses ?? 1;
          if (group.minCredits != null) {
            let capacity = 0;
            const creditCount = available
              .map((candidate) => candidate.creditsOverride ?? candidate.course.credits)
              .sort((left, right) => right - left)
              .findIndex((credits) => (capacity += credits) >= group.minCredits!) + 1;
            if (creditCount > 0) requiredCount = Math.max(requiredCount, creditCount);
          }
          if (group.maxCourses != null && requiredCount > group.maxCourses) {
            throw new HttpError(409, "A nested choice has invalid minimum and maximum course constraints.");
          }
          const candidateIds = new Set(available.map((candidate) => candidate.courseId));
          const alreadyPlanned = new Set(currentCourses.filter((course) => candidateIds.has(course.courseId)).map((course) => course.courseId)).size;
          const existingForGroup = existingNestedSlots.filter((existingSlot) => existingSlot.requirementId === requirementId);
          const needed = Math.max(0, requiredCount - alreadyPlanned - existingForGroup.length);
          const usedSequences = new Set(existingForGroup.map((existingSlot) => existingSlot.sequence));
          let sequence = 0;
          for (let index = 0; index < needed; index++) {
            while (usedSequences.has(sequence)) sequence++;
            nestedSlotData.push({
              planId, requirementId, sequence: sequence++, status: "OPEN", source: "AUTO_FILL",
              termKey: plannedCourses[0]?.termKey ?? slot.termKey ?? "",
            });
          }
        }
        if (nestedSlotData.length) await tx.planRequirementSlot.createMany({ data: nestedSlotData, skipDuplicates: true });
      }
    }
    const requirementSlots = await tx.planRequirementSlot.findMany({
      where: { planId },
      orderBy: [{ sequence: "asc" }, { id: "asc" }],
      include: { requirement: true, selectedCourse: true, courseLinks: { include: { course: true } } },
    }) ?? [];
    return { slot: updated, plannedCourse: plannedCourses[0] ?? null, plannedCourses, requirementSlots };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
