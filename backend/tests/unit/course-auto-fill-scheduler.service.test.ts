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

  it("keeps existing assignments and never exceeds the 18-credit limit", () => {
    const result = scheduleCourseAutoFill({
      proposal: proposal([ids.a]), terms,
      existingCourses: [{ courseId: ids.b, credits: 16, termKey: "fall-2026" }],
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

  it("assigns choice slots while reserving their maximum candidate credits", () => {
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

    expect(result.slots[0]!.termKey).toBe("winter-2027");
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
