import type { PlanRequirementSlot, RequirementCourseLink, RequirementNode } from "./api/client";

export type SlotCandidate = Pick<RequirementCourseLink, "course" | "creditsOverride" | "minGrade">;

export function findRequirement(groups: readonly RequirementNode[], id: string): RequirementNode | null {
  for (const group of groups) {
    if (group.id === id) return group;
    const child = findRequirement(group.children, id);
    if (child) return child;
  }
  return null;
}

export function findRequirementPath(group: RequirementNode, id: string): RequirementNode[] | null {
  if (group.id === id) return [group];
  for (const child of group.children) {
    const path = findRequirementPath(child, id);
    if (path) return [group, ...path];
  }
  return null;
}

export function descendantCandidates(group: RequirementNode): SlotCandidate[] {
  const candidates = [...group.courses, ...group.children.flatMap(descendantCandidates)];
  return [...new Map(candidates.map((candidate) => [candidate.course.id.toLowerCase(), candidate])).values()];
}

/** Courses made mandatory by an ALL branch; nested ANY branches remain choices. */
export function requiredCandidatesFor(group: RequirementNode): SlotCandidate[] {
  const candidates = [
    ...group.courses,
    ...group.children.filter((child) => child.operator === "ALL").flatMap(requiredCandidatesFor),
  ];
  return [...new Map(candidates.map((candidate) => [candidate.course.id.toLowerCase(), candidate])).values()];
}

export function effectiveCredits(candidate: SlotCandidate): number {
  return candidate.creditsOverride ?? candidate.course.credits;
}

export function requirementProgress(group: RequirementNode, slots: readonly PlanRequirementSlot[]) {
  const relevant = slots.filter((slot) => slot.requirementId === group.id);
  const selectedCourseIds = new Set(
    relevant
      .filter((slot) => slot.status === "SELECTED")
      .flatMap((slot) => slot.courseLinks.map((link) => link.courseId.toLowerCase())),
  );
  const candidates = descendantCandidates(group);
  const creditsById = new Map(candidates.map((candidate) => [candidate.course.id.toLowerCase(), effectiveCredits(candidate)]));
  const selectedCredits = [...selectedCourseIds].reduce((sum, id) => sum + (creditsById.get(id) ?? 0), 0);
  const requiredCourses = group.operator === "ANY" ? group.minCourses ?? 1 : candidates.length;
  const selectedSlots = relevant.filter((slot) => slot.status === "SELECTED").length;
  const dismissedSlots = relevant.filter((slot) => slot.status === "DISMISSED").length;
  const openSlots = relevant.filter((slot) => slot.status === "OPEN").length;
  return {
    requiredCourses,
    selectedCourses: selectedCourseIds.size,
    selectedCourseIds,
    selectedCredits,
    selectedSlots,
    dismissedSlots,
    openSlots,
    courseCountMet: selectedCourseIds.size >= requiredCourses,
    creditMinimumMet: group.minCredits == null || selectedCredits >= group.minCredits,
    complete: selectedCourseIds.size >= requiredCourses && (group.minCredits == null || selectedCredits >= group.minCredits),
  };
}

export function constraintSummary(group: RequirementNode): string {
  const constraints: string[] = [];
  if (group.operator === "ALL") constraints.push("Complete every required option");
  else constraints.push(`Choose at least ${group.minCourses ?? 1}`);
  if (group.minCredits != null) constraints.push(`at least ${group.minCredits} credits`);
  if (group.maxCourses != null) constraints.push(`no more than ${group.maxCourses} courses`);
  if (group.maxCredits != null) constraints.push(`no more than ${group.maxCredits} credits`);
  return constraints.join(" · ");
}
