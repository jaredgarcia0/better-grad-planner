import { describe, expect, it } from "vitest";
import { scheduleCourseAutoFill } from "../../src/services/course-auto-fill-scheduler.service.js";

const ids = {
  a: "33333333-3333-4333-8333-333333333333",
  b: "33333333-3333-4333-8333-333333333334",
  slot: "55555555-5555-4555-8555-555555555555",
};
const course = (id: string, code: string, credits = 3) => ({ id, code, title: code, credits, active: true });
const terms = [
  { key: "fall-2026", startsOn: new Date("2026-09-01") },
  { key: "winter-2027", startsOn: new Date("2027-01-01") },
];
const proposal = (courseIds: string[]) => ({
  requiredCourses: courseIds.map((id, index) => ({ course: course(id, `CS ${index + 1}`), requirementIds: [] })),
  slots: [], existingCourseIds: [], unresolved: [],
});

describe("scheduleCourseAutoFill", () => {
  it("places prerequisites before dependents and expands missing prerequisites", () => {
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.b]), terms,
      prerequisiteEdges: [{
        courseId: ids.b, prerequisiteCourse: course(ids.a, "CS 101"), type: "PREREQUISITE", groupNumber: 0, isAlternative: false,
      }],
      existingCourses: [],
    });

    expect(result.requiredCourses.map((item) => item.course.id)).toEqual([ids.a, ids.b]);
    expect(result.requiredCourses.map((item) => item.termKey)).toEqual(["fall-2026", "winter-2027"]);
  });

  it("places a corequisite in the same term when it is already scheduled", () => {
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.a]),
      terms,
      existingCourses: [{ courseId: ids.b, credits: 3, termKey: "fall-2026" }],
      prerequisiteEdges: [{
        courseId: ids.a,
        prerequisiteCourse: course(ids.b, "CS 102", 3),
        type: "COREQUISITE",
        groupNumber: 0,
        isAlternative: false,
      }],
    });

    expect(result.requiredCourses[0]!.termKey).toBe("fall-2026");
    expect(result.termCredits).toContainEqual({ termKey: "fall-2026", credits: 6 });
  });

  it("uses a satisfied alternative prerequisite without adding another alternative", () => {
    const alternative = "33333333-3333-4333-8333-333333333335";
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.b]), terms, existingCourses: [], completedCourseIds: [alternative],
      prerequisiteEdges: [
        { courseId: ids.b, prerequisiteCourse: course(ids.a, "CS 101"), type: "PREREQUISITE", groupNumber: 0, isAlternative: true },
        { courseId: ids.b, prerequisiteCourse: course(alternative, "MATH 108"), type: "PREREQUISITE", groupNumber: 0, isAlternative: true },
      ],
    });

    expect(result.requiredCourses.map((item) => item.course.id)).toEqual([ids.b]);
    expect(result.requiredCourses[0]!.termKey).toBe("fall-2026");
  });

  it("keeps existing assignments and never exceeds the 18-credit limit", () => {
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.a]), terms,
      existingCourses: [{ courseId: ids.b, credits: 16, termKey: "fall-2026" }],
    });

    expect(result.requiredCourses[0]!.termKey).toBe("winter-2027");
  });

  it("keeps generated work at 15 credits per selected semester when the range can fit it", () => {
    const result = scheduleCourseAutoFill({
      proposal: {
        requiredCourses: [ids.a, ids.b, "33333333-3333-4333-8333-333333333335", "33333333-3333-4333-8333-333333333336"]
          .map((id, index) => ({ course: course(id, `CS ${index + 1}`, 4), requirementIds: [] })),
        slots: [], existingCourseIds: [], unresolved: [],
      },
      terms,
      existingCourses: [],
    });
    expect(result.requiredCourses.filter((item) => item.termKey === "fall-2026")).toHaveLength(3);
    expect(result.requiredCourses.filter((item) => item.termKey === "winter-2027")).toHaveLength(1);
  });

  it("uses up to 18 credits only when the selected workload cannot fit at 15", () => {
    const result = scheduleCourseAutoFill({
      proposal: {
        requiredCourses: [ids.a, ids.b, "33333333-3333-4333-8333-333333333335", "33333333-3333-4333-8333-333333333336"]
          .map((id, index) => ({ course: course(id, `CS ${index + 1}`, 8), requirementIds: [] })),
        slots: [], existingCourseIds: [], unresolved: [],
      },
      terms,
      existingCourses: [],
    });
    expect(result.requiredCourses.filter((item) => item.termKey === "fall-2026")).toHaveLength(2);
    expect(result.requiredCourses.filter((item) => item.termKey === "winter-2027")).toHaveLength(2);
  });

  it("schedules only the two semesters selected for the plan", () => {
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.a]),
      terms: [
        { key: "winter-2027", startsOn: new Date("2027-01-01") },
        { key: "spring-2027", startsOn: new Date("2027-05-01") },
        { key: "fall-2027", startsOn: new Date("2027-09-01") },
      ],
      planningSeasons: ["winter", "fall"],
      existingCourses: [],
    });
    expect(result.requiredCourses[0]!.termKey).toBe("winter-2027");
  });

  it("does not place a dependent before an unassigned existing prerequisite", () => {
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.b]), terms,
      existingCourses: [{ courseId: ids.a, credits: 3, termKey: null }],
      prerequisiteEdges: [{
        courseId: ids.b, prerequisiteCourse: course(ids.a, "CS 101"), type: "PREREQUISITE", groupNumber: 0, isAlternative: false,
      }],
    });
    expect(result.requiredCourses[0]!.termKey).toBe("");
    expect(result.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ code: "SCHEDULING_CONFLICT" })]));
  });

  it("does not assign courses or reserve terms while choices remain open", () => {
    const result = scheduleCourseAutoFill({
      proposal: {
        ...proposal([]),
        slots: [{
          requirementId: ids.slot, sequence: 0, programId: "program", requirementName: "Elective", requirementDescription: null,
          requiredCount: 1, minCredits: null, maxCourses: null, maxCredits: null,
          candidates: [{ course: course(ids.a, "A", 4) }, { course: course(ids.b, "B", 3), creditsOverride: 5 }],
        }],
      },
      terms,
      existingCourses: [{ courseId: "existing", credits: 14, termKey: "fall-2026" }],
    });

    expect(result.slots[0]!.termKey).toBe("");
  });

  it("reports an actionable conflict instead of silently assigning an empty term", () => {
    const result = scheduleCourseAutoFill({ proposal: proposal([ids.a]), terms: [], existingCourses: [] });
    expect(result.requiredCourses[0]!.termKey).toBeUndefined();
    expect(result.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ code: "NO_SCHEDULING_TERMS" })]));
  });

  it("reports prerequisite cycles without scheduling invalid coursework", () => {
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.a]), terms,
      prerequisiteEdges: [
        { courseId: ids.a, prerequisiteCourse: course(ids.b, "B"), type: "PREREQUISITE", groupNumber: 0, isAlternative: false },
        { courseId: ids.b, prerequisiteCourse: course(ids.a, "A"), type: "PREREQUISITE", groupNumber: 0, isAlternative: false },
      ],
      existingCourses: [],
    });
    expect(result.requiredCourses.every((item) => item.termKey === "")).toBe(true);
    expect(result.unresolved).toEqual(expect.arrayContaining([expect.objectContaining({ code: "PREREQUISITE_CYCLE" })]));
  });
});
