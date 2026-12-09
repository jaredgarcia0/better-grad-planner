import type {
  AutoFillProposal,
  CatalogCourse,
  ProposedCourse,
  ProposedRequirementSlot,
  UnresolvedRequirement,
} from "./course-auto-fill.service.js";

export type SchedulerTerm = { key: string; startsOn: Date };
export type ScheduledPlanCourse = { courseId: string; credits: number; termKey: string | null };
export type PrerequisiteEdge = {
  courseId: string;
  prerequisiteCourse: CatalogCourse;
  type: "PREREQUISITE" | "COREQUISITE";
  groupNumber: number;
  isAlternative: boolean;
};

export type CourseAutoFillScheduleInput = {
  proposal: AutoFillProposal;
  terms: readonly SchedulerTerm[];
  startTerm?: string | null;
  endTerm?: string | null;
  planningSeasons?: readonly ("winter" | "spring" | "fall")[];
  existingCourses: readonly ScheduledPlanCourse[];
  completedCourseIds?: readonly string[];
  prerequisiteEdges?: readonly PrerequisiteEdge[];
  /** Selected slot courses already persisted on the plan but still awaiting scheduling. */
  pendingCourses?: readonly ProposedCourse[];
};

const courseKey = (id: string) => id.toLowerCase();
const termRank = (term: string) => {
  const match = /^(winter|spring|fall)-(\d{4})$/.exec(term);
  if (!match) return Number.NaN;
  return Number(match[2]) * 3 + ({ winter: 0, spring: 1, fall: 2 }[match[1]!]!);
};

function issue(code: UnresolvedRequirement["code"], message: string, requirementId?: string): UnresolvedRequirement {
  return { code, message, ...(requirementId ? { requirementId } : {}) };
}

/**
 * Deterministically assign an already-resolved proposal to real catalog terms.
 * It intentionally does not move existing work.  A failed placement is retained
 * with an empty term key and an actionable warning, so apply remains safe.
 */
export function scheduleCourseAutoFill(input: CourseAutoFillScheduleInput): AutoFillProposal {
  const terms = [...input.terms]
    .filter((term) => Number.isFinite(termRank(term.key)))
    .sort((a, b) => +a.startsOn - +b.startsOn || a.key.localeCompare(b.key))
    .filter((term) => (!input.startTerm || termRank(term.key) >= termRank(input.startTerm))
      && (!input.endTerm || termRank(term.key) <= termRank(input.endTerm)))
    .filter((term) => !input.planningSeasons || input.planningSeasons.includes(term.key.split("-")[0] as "winter" | "spring" | "fall"));
  const unresolved = [...input.proposal.unresolved];
  // An unresolved choice must not reserve a term or schedule partial work.
  // The final selection pass schedules the complete resolved course set.
  if (input.proposal.slots.length) {
    return {
      ...input.proposal,
      requiredCourses: input.proposal.requiredCourses.map((course) => ({ ...course, termKey: "" })),
      slots: input.proposal.slots.map((slot) => ({ ...slot, termKey: "" })),
      termCredits: [],
    };
  }
  if (!terms.length && (input.proposal.requiredCourses.length || input.proposal.slots.length)) {
    return {
      ...input.proposal,
      unresolved: [...unresolved, issue("NO_SCHEDULING_TERMS", "No valid academic terms are available within this plan's semester range.")],
    };
  }

  const termByKey = new Map(terms.map((term, index) => [term.key, index]));
  const loads = new Array<number>(terms.length).fill(0);
  const placed = new Map<string, number>();
  for (const course of input.existingCourses) {
    const index = course.termKey ? termByKey.get(course.termKey) : undefined;
    if (index === undefined) continue;
    loads[index] += course.credits;
    placed.set(courseKey(course.courseId), index);
  }
  loads.forEach((load, index) => {
    if (load > 18) {
      unresolved.push(issue("SCHEDULING_CONFLICT", `${terms[index]!.key} already contains ${load} credits; auto-fill cannot schedule into an over-cap term.`));
    }
  });
  const completed = new Set((input.completedCourseIds ?? []).map(courseKey));
  // Only explicit pending courses are awaiting this complete scheduling pass.
  // Other unassigned existing courses remain dependency conflicts.
  const pendingCourseIds = new Set((input.pendingCourses ?? []).map((course) => courseKey(course.course.id)));
  const existing = new Set(input.existingCourses
    .filter((course) => Boolean(course.termKey) || !pendingCourseIds.has(courseKey(course.courseId)))
    .map((course) => courseKey(course.courseId)));
  const satisfied = new Set([...completed, ...existing]);

  const allCourses = new Map<string, ProposedCourse>();
  input.proposal.requiredCourses.forEach((course) => allCourses.set(courseKey(course.course.id), { ...course, requirementIds: [...course.requirementIds] }));
  input.pendingCourses?.forEach((course) => {
    const id = courseKey(course.course.id);
    if (!allCourses.has(id)) allCourses.set(id, { ...course, requirementIds: [...course.requirementIds] });
  });
  const edgesByCourse = new Map<string, PrerequisiteEdge[]>();
  for (const edge of input.prerequisiteEdges ?? []) {
    const key = courseKey(edge.courseId);
    const edges = edgesByCourse.get(key) ?? [];
    edges.push(edge);
    edgesByCourse.set(key, edges);
  }

  // Expand required prerequisites. For an alternative group, prefer work the
  // student has already satisfied; otherwise choose the first stable catalog ID.
  const pending = [...allCourses.values()];
  while (pending.length) {
    const course = pending.pop()!;
    const edges = edgesByCourse.get(courseKey(course.course.id)) ?? [];
    const groups = new Map<number, PrerequisiteEdge[]>();
    edges.forEach((edge) => {
      const group = groups.get(edge.groupNumber) ?? [];
      group.push(edge);
      groups.set(edge.groupNumber, group);
    });
    for (const group of groups.values()) {
      const alternatives = group.some((edge) => edge.isAlternative);
      const choices = alternatives ? [...group].sort((a, b) => a.prerequisiteCourse.id.localeCompare(b.prerequisiteCourse.id)) : group;
      const chosen = alternatives
        ? choices.find((edge) => satisfied.has(courseKey(edge.prerequisiteCourse.id))) ?? choices[0]
        : undefined;
      for (const edge of chosen ? [chosen] : choices) {
        const prerequisite = edge.prerequisiteCourse;
        const prerequisiteKey = courseKey(prerequisite.id);
        if (!satisfied.has(prerequisiteKey) && !allCourses.has(prerequisiteKey)) {
          const proposed = { course: prerequisite, requirementIds: [] };
          allCourses.set(prerequisiteKey, proposed);
          pending.push(proposed);
        }
      }
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cyclic = new Set<string>();
  const order: ProposedCourse[] = [];
  const dependencies = (course: ProposedCourse) => {
    const groups = new Map<number, PrerequisiteEdge[]>();
    (edgesByCourse.get(courseKey(course.course.id)) ?? []).filter((edge) => edge.type === "PREREQUISITE").forEach((edge) => {
      const group = groups.get(edge.groupNumber) ?? [];
      group.push(edge);
      groups.set(edge.groupNumber, group);
    });
    return [...groups.values()].flatMap((group) => {
      const alternatives = group.some((edge) => edge.isAlternative);
      const selected = alternatives
        ? [...group].sort((a, b) => a.prerequisiteCourse.id.localeCompare(b.prerequisiteCourse.id))
          .find((edge) => satisfied.has(courseKey(edge.prerequisiteCourse.id)))
          ?? [...group].sort((a, b) => a.prerequisiteCourse.id.localeCompare(b.prerequisiteCourse.id))[0]
        : undefined;
      return (selected ? [selected] : group).map((edge) => edge.prerequisiteCourse.id);
    });
  };
  const visit = (course: ProposedCourse) => {
    const key = courseKey(course.course.id);
    if (visited.has(key) || satisfied.has(key)) return;
    if (visiting.has(key)) {
      visiting.forEach((courseId) => cyclic.add(courseId));
      unresolved.push(issue("PREREQUISITE_CYCLE", `A prerequisite cycle includes ${course.course.code}; it could not be scheduled.`));
      return;
    }
    visiting.add(key);
    dependencies(course).forEach((id) => {
      const prerequisite = allCourses.get(courseKey(id));
      if (prerequisite) visit(prerequisite);
    });
    visiting.delete(key);
    visited.add(key);
    order.push(course);
  };
  [...allCourses.values()].sort((a, b) => a.course.id.localeCompare(b.course.id)).forEach(visit);

  const scheduled = new Map<string, string>();
  // Fifteen credits is the normal target. Relax only when the complete
  // workload cannot fit in the available calendar at that target; the hard
  // 18-credit ceiling is still enforced for every individual term below.
  const selectedCredits = [...allCourses.values()]
    .filter((course) => !satisfied.has(courseKey(course.course.id)))
    .reduce((sum, course) => sum + course.course.credits, 0);
  const maxCreditsPerTerm = loads.reduce((sum, load) => sum + load, 0) + selectedCredits > terms.length * 15
    ? 18
    : 15;
  for (const course of order) {
    const key = courseKey(course.course.id);
    if (satisfied.has(key) || cyclic.has(key)) continue;
    let earliest = 0;
    let hasUnscheduledPrerequisite = false;
    let corequisiteTerm: number | undefined;
    for (const prerequisiteId of dependencies(course)) {
      const prerequisiteKey = courseKey(prerequisiteId);
      const prerequisiteIndex = placed.get(prerequisiteKey);
      if (prerequisiteIndex !== undefined) earliest = Math.max(earliest, prerequisiteIndex + 1);
      else if (existing.has(prerequisiteKey) && !completed.has(prerequisiteKey)) hasUnscheduledPrerequisite = true;
    }
    for (const edge of (edgesByCourse.get(key) ?? []).filter((edge) => edge.type === "COREQUISITE")) {
      const index = placed.get(courseKey(edge.prerequisiteCourse.id));
      if (index === undefined) continue;
      if (corequisiteTerm !== undefined && corequisiteTerm !== index) {
        unresolved.push(issue("SCHEDULING_CONFLICT", `${course.course.code} has corequisites assigned to different terms.`));
        hasUnscheduledPrerequisite = true;
        break;
      }
      corequisiteTerm = index;
    }
    if (hasUnscheduledPrerequisite) {
      unresolved.push(issue("SCHEDULING_CONFLICT", `${course.course.code} depends on a planned prerequisite with no assigned term.`));
      continue;
    }
    const eligible = loads.map((load, termIndex) => ({ load, termIndex }))
      .filter(({ load, termIndex }) => termIndex >= earliest
        && (corequisiteTerm === undefined || termIndex === corequisiteTerm)
        && load + course.course.credits <= maxCreditsPerTerm
        && load + course.course.credits <= 18);
    // Preserve chronological feasibility, but use a term that reaches the
    // preferred 12–15 credit band when one is available.
    const preferred = eligible.find(({ load }) => load + course.course.credits >= 12 && load + course.course.credits <= 15);
    const index = (preferred ?? eligible[0])?.termIndex ?? -1;
    if (index < 0) {
      unresolved.push(issue("SCHEDULING_CONFLICT", `No term can fit ${course.course.code} after its prerequisites without exceeding ${maxCreditsPerTerm} credits.`));
      continue;
    }
    loads[index] += course.course.credits;
    placed.set(key, index);
    scheduled.set(key, terms[index]!.key);
  }

  const orderedCourseKeys = new Set(order.map((course) => courseKey(course.course.id)));
  const requiredCourses = [...order, ...[...allCourses.values()].filter((course) => !orderedCourseKeys.has(courseKey(course.course.id)))].map((course) => ({
    ...course,
    termKey: scheduled.get(courseKey(course.course.id)) ?? "",
  }));
  const slots: ProposedRequirementSlot[] = input.proposal.slots.map((slot) => {
    const reservedCredits = Math.max(...slot.candidates.map((candidate) => candidate.creditsOverride ?? candidate.course.credits));
    const index = loads.findIndex((load) => load + reservedCredits <= maxCreditsPerTerm && load + reservedCredits <= 18);
    if (index < 0) {
      unresolved.push(issue("SCHEDULING_CONFLICT", `No term can reserve space for the “${slot.requirementName}” choice.`, slot.requirementId));
      return { ...slot, termKey: "" };
    }
    loads[index] += reservedCredits;
    return { ...slot, termKey: terms[index]!.key };
  });
  return {
    requiredCourses,
    slots,
    existingCourseIds: input.proposal.existingCourseIds,
    unresolved,
    termCredits: terms.map((term, index) => ({ termKey: term.key, credits: loads[index]! })),
  };
}
