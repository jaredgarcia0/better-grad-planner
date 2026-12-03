/**
 * Pure requirement-tree resolver for course auto-fill.
 *
 * Persistence, prerequisite expansion, and semester scheduling deliberately
 * live outside this module.  Keeping this part free of Prisma and HTTP makes
 * catalog semantics testable before an auto-fill proposal is applied.
 */
export type ProgramRole = "MAJOR" | "MINOR" | "CERTIFICATE";
export type CatalogDegreeType =
  | "ASSOCIATE"
  | "BACHELOR"
  | "MASTER"
  | "DOCTORATE"
  | "CERTIFICATE"
  | "MINOR"
  | "CLUSTER"
  | "GENERAL_EDUCATION"
  | "OTHER";

export type CatalogCourse = {
  id: string;
  code: string;
  title: string;
  credits: number;
  active?: boolean;
};

export type RequirementCourse = {
  course: CatalogCourse;
  minGrade?: string | null;
  creditsOverride?: number | null;
};

export type RequirementNode = {
  id: string;
  programId: string;
  name: string;
  description?: string | null;
  operator: "ALL" | "ANY";
  minCourses?: number | null;
  maxCourses?: number | null;
  minCredits?: number | null;
  maxCredits?: number | null;
  courses: RequirementCourse[];
  children: RequirementNode[];
};

export type AutoFillProgram = {
  id: string;
  role: ProgramRole;
  /** Catalog degree type, used to enforce the workspace program-role rules. */
  degreeType: CatalogDegreeType;
  /** The major's catalog-selected general-education program, if any. */
  generalEducationProgramId?: string | null;
};

export type ExistingRequirementSlot = {
  requirementId: string;
  sequence: number;
  status: "OPEN" | "SELECTED" | "DISMISSED";
  selectedCourseId?: string | null;
};

export type AutoFillResolverInput = {
  programs: AutoFillProgram[];
  /** Root requirement nodes keyed by catalog program ID. */
  requirementTrees: ReadonlyMap<string, readonly RequirementNode[]>;
  existingCourseIds?: readonly string[];
  existingSlots?: readonly ExistingRequirementSlot[];
  /** Safety ceiling shared with workspace snapshots. Defaults to 500. */
  maximumItems?: number;
};

export type ProposedCourse = {
  course: CatalogCourse;
  /** Every required group that this one planned course covers. */
  requirementIds: string[];
  /** Filled by the semester scheduler; empty only when it reports a conflict. */
  termKey?: string;
};

export type ProposedRequirementSlot = {
  requirementId: string;
  sequence: number;
  programId: string;
  requirementName: string;
  requirementDescription: string | null;
  requiredCount: number;
  minCredits: number | null;
  maxCourses: number | null;
  maxCredits: number | null;
  candidates: RequirementCourse[];
  /** Filled by the semester scheduler; empty only when it reports a conflict. */
  termKey?: string;
};

export type UnresolvedRequirement = {
  code:
    | "INVALID_PROGRAM_SELECTION"
    | "MISSING_REQUIREMENT_TREE"
    | "DUPLICATE_REQUIREMENT"
    | "CYCLIC_REQUIREMENT_TREE"
    | "INVALID_CARDINALITY"
    | "NO_ELIGIBLE_CANDIDATES"
    | "INACTIVE_REQUIRED_COURSE"
    | "ITEM_LIMIT_EXCEEDED"
    | "NO_SCHEDULING_TERMS"
    | "PREREQUISITE_CYCLE"
    | "SCHEDULING_CONFLICT";
  message: string;
  programId?: string;
  requirementId?: string;
};

export type AutoFillProposal = {
  /** Missing, unambiguous courses only; existing courses are never re-added. */
  requiredCourses: ProposedCourse[];
  /** Missing choice slots only; existing OPEN/DISMISSED slots are preserved. */
  slots: ProposedRequirementSlot[];
  /** Planned courses that already satisfy a required path or choice group. */
  existingCourseIds: string[];
  unresolved: UnresolvedRequirement[];
};

const key = (id: string) => id.toLowerCase();

function uniqueCourses(courses: readonly RequirementCourse[]) {
  const byId = new Map<string, RequirementCourse>();
  for (const candidate of courses) {
    if (candidate.course.active !== false && !byId.has(key(candidate.course.id))) {
      byId.set(key(candidate.course.id), candidate);
    }
  }
  return [...byId.values()];
}

/** Candidate courses may be linked directly or inside a nested catalog group. */
function descendantCandidates(node: RequirementNode, visiting = new Set<string>()): RequirementCourse[] {
  if (visiting.has(key(node.id))) return [];
  const next = new Set(visiting);
  next.add(key(node.id));
  return uniqueCourses([
    ...node.courses,
    ...node.children.flatMap((child) => descendantCandidates(child, next)),
  ]);
}

function validProgramSelection(programs: readonly AutoFillProgram[]) {
  const majors = programs.filter((program) => program.role === "MAJOR");
  const uniqueIds = new Set(programs.map((program) => key(program.id)));
  return majors.length === 1 && uniqueIds.size === programs.length && programs.every((program) =>
    (program.role === "MAJOR" && ["ASSOCIATE", "BACHELOR", "MASTER", "DOCTORATE"].includes(program.degreeType))
    || (program.role === "MINOR" && program.degreeType === "MINOR")
    || (program.role === "CERTIFICATE" && program.degreeType === "CERTIFICATE"),
  );
}

/**
 * Normalize selected catalog requirements into missing required courses and
 * editable choice slots.  An ANY node never chooses a course automatically.
 * Nested ANY nodes are evaluated independently, retaining their own count.
 */
export function resolveCourseAutoFill(input: AutoFillResolverInput): AutoFillProposal {
  const requiredByCourseId = new Map<string, ProposedCourse>();
  const existingCourses = new Set((input.existingCourseIds ?? []).map(key));
  const matchedExistingCourseIds = new Set<string>();
  const unresolved: UnresolvedRequirement[] = [];
  const slots: ProposedRequirementSlot[] = [];
  const maximumItems = input.maximumItems ?? 500;

  if (!validProgramSelection(input.programs)) {
    return {
      requiredCourses: [], slots: [], existingCourseIds: [],
      unresolved: [{
        code: "INVALID_PROGRAM_SELECTION",
        message: "Exactly one major and no duplicate selected programs are required.",
      }],
    };
  }

  const selectedProgramIds = new Set(input.programs.map((program) => key(program.id)));
  const major = input.programs.find((program) => program.role === "MAJOR")!;
  if (major.generalEducationProgramId) selectedProgramIds.add(key(major.generalEducationProgramId));

  const existingSlotsByRequirement = new Map<string, ExistingRequirementSlot[]>();
  for (const slot of input.existingSlots ?? []) {
    const slotsForRequirement = existingSlotsByRequirement.get(key(slot.requirementId)) ?? [];
    slotsForRequirement.push(slot);
    existingSlotsByRequirement.set(key(slot.requirementId), slotsForRequirement);
  }

  const seenRequirementIds = new Set<string>();
  const resolveNode = (node: RequirementNode, ancestors: ReadonlySet<string>) => {
    const requirementKey = key(node.id);
    if (ancestors.has(requirementKey)) {
      unresolved.push({ code: "CYCLIC_REQUIREMENT_TREE", requirementId: node.id, programId: node.programId,
        message: `Requirement “${node.name}” contains a cycle and could not be resolved.` });
      return;
    }
    if (seenRequirementIds.has(requirementKey)) {
      unresolved.push({ code: "DUPLICATE_REQUIREMENT", requirementId: node.id, programId: node.programId,
        message: `Requirement “${node.name}” appeared more than once and was only evaluated once.` });
      return;
    }
    seenRequirementIds.add(requirementKey);
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(requirementKey);

    if (node.operator === "ALL") {
      for (const link of node.courses) {
        if (link.course.active === false) {
          unresolved.push({ code: "INACTIVE_REQUIRED_COURSE", requirementId: node.id, programId: node.programId,
            message: `Required course ${link.course.code} is inactive and was not added.` });
          continue;
        }
        const courseKey = key(link.course.id);
        if (existingCourses.has(courseKey)) {
          matchedExistingCourseIds.add(courseKey);
          continue;
        }
        const proposed = requiredByCourseId.get(courseKey);
        if (proposed) proposed.requirementIds.push(node.id);
        else requiredByCourseId.set(courseKey, { course: link.course, requirementIds: [node.id] });
      }
    } else {
      const requiredCount = node.minCourses ?? 1;
      if (!Number.isInteger(requiredCount) || requiredCount < 1
        || (node.maxCourses !== null && node.maxCourses !== undefined && requiredCount > node.maxCourses)) {
        unresolved.push({ code: "INVALID_CARDINALITY", requirementId: node.id, programId: node.programId,
          message: `Choice requirement “${node.name}” has an invalid course count.` });
      } else {
        const candidates = descendantCandidates(node);
        if (!candidates.length) {
          unresolved.push({ code: "NO_ELIGIBLE_CANDIDATES", requirementId: node.id, programId: node.programId,
            message: `Choice requirement “${node.name}” has no active eligible courses.` });
        } else {
          const candidateIds = new Set(candidates.map((candidate) => key(candidate.course.id)));
          const alreadyPlanned = [...existingCourses].filter((courseId) => candidateIds.has(courseId));
          alreadyPlanned.forEach((courseId) => matchedExistingCourseIds.add(courseId));
          const missingChoices = Math.max(0, requiredCount - alreadyPlanned.length);
          const existingSlots = existingSlotsByRequirement.get(requirementKey) ?? [];
          const retainedSlots = existingSlots.filter((slot) =>
            slot.status === "OPEN" || slot.status === "DISMISSED" ||
            (slot.status === "SELECTED" && slot.selectedCourseId !== null && slot.selectedCourseId !== undefined),
          );
          const newSlotCount = Math.max(0, missingChoices - retainedSlots.length);
          const usedSequences = new Set(existingSlots.map((slot) => slot.sequence));
          let sequence = 0;
          for (let index = 0; index < newSlotCount; index++) {
            while (usedSequences.has(sequence)) sequence++;
            slots.push({
              requirementId: node.id,
              sequence: sequence++,
              programId: node.programId,
              requirementName: node.name,
              requirementDescription: node.description ?? null,
              requiredCount,
              minCredits: node.minCredits ?? null,
              maxCourses: node.maxCourses ?? null,
              maxCredits: node.maxCredits ?? null,
              candidates,
            });
          }
        }
      }
    }

    for (const child of node.children) resolveNode(child, nextAncestors);
  };

  for (const programId of selectedProgramIds) {
    const roots = input.requirementTrees.get(programId)
      ?? [...input.requirementTrees.entries()].find(([id]) => key(id) === programId)?.[1];
    if (!roots) {
      unresolved.push({ code: "MISSING_REQUIREMENT_TREE", programId,
        message: "No requirement tree is available for a selected program." });
      continue;
    }
    for (const root of roots) resolveNode(root, new Set());
  }

  const requiredCourses = [...requiredByCourseId.values()];
  if (requiredCourses.length + slots.length > maximumItems) {
    return {
      requiredCourses: [], slots: [], existingCourseIds: [...matchedExistingCourseIds],
      unresolved: [...unresolved, {
        code: "ITEM_LIMIT_EXCEEDED",
        message: `Auto-fill would create more than the ${maximumItems}-item safety limit.`,
      }],
    };
  }
  return { requiredCourses, slots, existingCourseIds: [...matchedExistingCourseIds], unresolved };
}
