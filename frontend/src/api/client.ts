import type { CourseStatus } from "../courseStatus";
import type { DashboardLayout } from "../dashboardLayout";

export type Pagination = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type Course = {
  id: string;
  code: string;
  title: string;
  credits: number;
  level?: string | null;
  active?: boolean;
  description?: string | null;
  department?: { name?: string; code?: string } | null;
};
export type Department = {
  id: string;
  universityId: string;
  code: string;
  name: string;
};

export type University = {
  id: string;
  name: string;
  shortName?: string | null;
};
export type Program = {
  id: string;
  name: string;
  degreeType?: string | null;
  code?: string;
  catalogYear?: number | null;
  totalCredits?: number | null;
};
export type RequirementGroup = {
  id: string;
  programId: string;
  parentId?: string | null;
  name: string;
  description?: string | null;
  requirementType: string;
  operator: "ALL" | "ANY";
  sequence: number;
  minCourses?: number | null;
  maxCourses?: number | null;
  minCredits?: number | null;
  maxCredits?: number | null;
};
export type RequirementCourseLink = {
  id: string;
  requirementId: string;
  courseId: string;
  sequence: number;
  minGrade?: string | null;
  creditsOverride?: number | null;
  course: Pick<Course, "id" | "code" | "title" | "credits">;
};
export type RequirementNode = RequirementGroup & {
  courses: RequirementCourseLink[];
  children: RequirementNode[];
};
export type RequirementSlotStatus = "OPEN" | "SELECTED" | "DISMISSED";
export type RequirementSlotSource = "AUTO_FILL" | "MANUAL";
export type PlanRequirementSlot = {
  id: string;
  requirementId: string;
  sequence: number;
  selectedCourseId: string | null;
  status: RequirementSlotStatus;
  source: RequirementSlotSource;
  termKey: string | null;
  notes: string | null;
  requirement: RequirementGroup;
  selectedCourse: Course | null;
  courseLinks: { courseId: string; course: Course }[];
};
export type RequirementSlotMutation =
  | { selectedCourseId: string }
  | { selectedCourseIds: string[]; selectedRequirementId?: string }
  | { selectedCourseId: null; status: "OPEN" | "DISMISSED" };
export type RequirementSlotMutationResult = {
  slot: PlanRequirementSlot;
  plannedCourse: { course: Course; termKey: string | null } | null;
  plannedCourses?: { course: Course; termKey: string | null; status?: CourseStatus }[];
  requirementSlots?: PlanRequirementSlot[];
};
export type AutoFillRequirementCourse = {
  course: Course;
  minGrade?: string | null;
  creditsOverride?: number | null;
};
export type AutoFillProposal = {
  version: string;
  requiredCourses: { course: Course; requirementIds: string[]; termKey?: string }[];
  slots: {
    requirementId: string;
    sequence: number;
    programId: string;
    requirementName: string;
    requirementDescription: string | null;
    requiredCount: number;
    minCredits: number | null;
    maxCourses: number | null;
    maxCredits: number | null;
    candidates: AutoFillRequirementCourse[];
    termKey?: string;
  }[];
  existingCourseIds: string[];
  unresolved: { code: string; message: string; programId?: string; requirementId?: string }[];
  termCredits?: { termKey: string; credits: number }[];
  /** Retained choices from programs no longer selected for this plan. */
  staleSlots: {
    id: string;
    requirementId: string;
    sequence: number;
    requirementName: string;
    programId: string;
    status: RequirementSlotStatus;
  }[];
};
export type CoursePrerequisite = {
  id: string;
  courseId: string;
  prerequisiteCourseId: string;
  type: "PREREQUISITE" | "COREQUISITE";
  groupNumber: number;
  isAlternative: boolean;
  minimumGrade?: string | null;
};
export type ApiList<T> = { data: T[]; pagination: Pagination };
export type User = {
  id: string;
  email: string;
  emailVerifiedAt: string | null;
};

export type RequirementSectionId = "major" | "general" | "electives";
export type DegreePlan = {
  id: string;
  userId: string;
  programId: string;
  name: string;
  notes: string | null;
  requirementLayout: RequirementSectionId[] | null;
  dashboardLayout: DashboardLayout | null;
  programs: { programId: string; role: "MAJOR" | "MINOR" | "CERTIFICATE" }[] | null;
  startTerm: string | null;
  endTerm: string | null;
  planningSeasons: ("winter" | "spring" | "fall")[];
  program: Program;
  courses: {
    course: Course;
    termKey: string | null;
    status?: CourseStatus;
    term?: { name?: string; startDate?: string } | null;
  }[];
  requirementSlots?: PlanRequirementSlot[];
  status: "DRAFT" | "ARCHIVED" | "DECLARED";
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

const apiBaseUrl = import.meta.env?.VITE_API_URL ?? "";

export async function apiRequest<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    headers: { "Content-Type": "application/json", ...options?.headers },
    credentials: "include",
    ...options,
  });

  if (!response.ok) {
    const detail = await response.text();
    let message = detail;
    try {
      const parsed = JSON.parse(detail) as { error?: string; message?: string };
      message = parsed.error ?? parsed.message ?? detail;
    } catch {
      // Keep the raw response when the server did not return JSON.
    }
    throw new Error(
      `API request failed (${response.status}): ${message || response.statusText}`,
    );
  }

  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function register(email: string, password: string) {
  return apiRequest<{ message: string }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export function verifyEmail(email: string, code: string) {
  return apiRequest<{ data: User }>("/api/auth/verify-email", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
}

export function login(email: string, password: string) {
  return apiRequest<{ data: User }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export function requestPasswordReset(email: string) {
  return apiRequest<{ message: string }>("/api/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function resetPassword(email: string, code: string, password: string) {
  return apiRequest<{ message: string }>("/api/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ email, code, password }),
  });
}

export function getCurrentUser() {
  return apiRequest<{ data: User }>("/api/auth/me");
}

export function logout() {
  return apiRequest<void>("/api/auth/logout", { method: "POST" });
}

export function listCourses(
  query = "",
  page = 1,
  filters: { departmentId?: string; credits?: number } = {},
) {
  const params = new URLSearchParams({ page: String(page), pageSize: "8" });
  if (query.trim()) params.set("q", query.trim());
  if (filters.departmentId) params.set("departmentId", filters.departmentId);
  if (filters.credits !== undefined) params.set("credits", String(filters.credits));
  return apiRequest<ApiList<Course>>(`/api/courses?${params}`);
}

export function listDepartments() {
  return apiRequest<ApiList<Department>>("/api/departments?pageSize=100");
}

export function listUniversities() {
  return apiRequest<ApiList<University>>("/api/universities?pageSize=5");
}

export function listPrograms(
  query = "",
  options: { degreeType?: Program["degreeType"]; pageSize?: number } = {},
) {
  const params = new URLSearchParams({
    pageSize: String(options.pageSize ?? 5),
  });
  if (query.trim()) params.set("q", query.trim());
  if (options.degreeType) params.set("degreeType", options.degreeType);
  return apiRequest<ApiList<Program>>(`/api/programs?${params}`);
}

export function listProgramRequirements(programId: string) {
  return apiRequest<ApiList<RequirementGroup>>(
    `/api/programs/${programId}/requirements?pageSize=100`,
  );
}

/** Loads a program's nested requirement groups and embedded course summaries in one request. */
export function getProgramRequirementTree(programId: string) {
  return apiRequest<ApiList<RequirementNode>>(
    `/api/programs/${programId}/requirements?tree=true&pageSize=100`,
  );
}

/** Loads the catalog-selected general education program for a major. */
export function getMajorGeneralEducation(majorId: string) {
  return apiRequest<{ data: Program }>(
    `/api/programs/${majorId}/general-education`,
  );
}

export function listRequirementCourses(requirementId: string) {
  return apiRequest<ApiList<RequirementCourseLink>>(
    `/api/requirements/${requirementId}/courses?pageSize=100`,
  );
}

export function getCourse(courseId: string) {
  return apiRequest<{ data: Course }>(`/api/courses/${courseId}`);
}

export function listCoursePrerequisites(courseId: string) {
  return apiRequest<ApiList<CoursePrerequisite>>(
    `/api/courses/${courseId}/prerequisites?pageSize=100`,
  );
}

export function getProgram(programId: string) {
  return apiRequest<{ data: Program }>(`/api/programs/${programId}`);
}

export function listDegreePlans(page = 1) {
  return apiRequest<ApiList<DegreePlan>>(`/api/plans?pageSize=100&page=${page}`);
}

export type PlanWorkspaceInput = {
  name: string;
  programId: string;
  programs: NonNullable<DegreePlan["programs"]>;
  startTerm: string;
  endTerm: string;
  planningSeasons: ("winter" | "spring" | "fall")[];
  notes: string;
  requirementLayout?: RequirementSectionId[];
  dashboardLayout: DashboardLayout;
  courses: { courseId: string; termKey: string; status: CourseStatus }[];
  requirementSlots?: {
    requirementId: string;
    sequence: number;
    selectedCourseId: string | null;
    status: RequirementSlotStatus;
    source: RequirementSlotSource;
    termKey: string;
    notes?: string | null;
  }[];
};

export function saveDegreePlanWorkspace(planId: string, input: PlanWorkspaceInput) {
  return apiRequest<{ data: DegreePlan }>(`/api/plans/${planId}/workspace`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

/** Previews catalog-backed required courses and unresolved choice slots. */
export function previewCourseAutoFill(planId: string) {
  return apiRequest<{ data: AutoFillProposal }>(`/api/plans/${planId}/auto-fill/preview`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

/** Applies a fresh server-side proposal and returns the refreshed workspace. */
export function applyCourseAutoFill(planId: string, expectedVersion?: string) {
  return apiRequest<{ data: DegreePlan; proposal: AutoFillProposal }>(`/api/plans/${planId}/auto-fill`, {
    method: "POST",
    body: JSON.stringify(expectedVersion ? { expectedVersion } : {}),
  });
}

/** Changes one catalog requirement slot without rewriting the full plan workspace. */
export function mutateRequirementSlot(planId: string, slotId: string, mutation: RequirementSlotMutation) {
  return apiRequest<{ data: RequirementSlotMutationResult }>(`/api/plans/${planId}/requirement-slots/${slotId}`, {
    method: "PATCH",
    body: JSON.stringify(mutation),
  });
}

export function deleteDegreePlan(planId: string) {
  return apiRequest<void>(`/api/plans/${planId}`, { method: "DELETE" });
}
