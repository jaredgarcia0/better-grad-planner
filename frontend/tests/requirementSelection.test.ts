import test from "node:test";
import assert from "node:assert/strict";
import {
  courseStatusProgress,
  overallCourseStatusProgress,
  requiredCandidatesFor,
  requirementProgress,
} from "../src/requirementSelection.ts";
import type { PlanRequirementSlot, RequirementNode } from "../src/api/client.ts";
import type { CourseStatus } from "../src/courseStatus.ts";

const course = (id: string, credits = 3) => ({
  id: `link-${id}`, requirementId: "root", courseId: id, sequence: 0,
  course: { id, code: id.toUpperCase(), title: id, credits },
});
const node = (overrides: Partial<RequirementNode> = {}): RequirementNode => ({
  id: "root", programId: "program", name: "Requirement", requirementType: "ELECTIVE",
  operator: "ANY", sequence: 0, courses: [], children: [], ...overrides,
});
const slot = (id: string, courseIds: string[], status: PlanRequirementSlot["status"] = "SELECTED"): PlanRequirementSlot => ({
  id, requirementId: "root", sequence: 0, selectedCourseId: courseIds[0] ?? null,
  status, source: "AUTO_FILL", termKey: null, notes: null,
  requirement: node(), selectedCourse: null,
  courseLinks: courseIds.map((courseId) => ({ courseId, course: course(courseId).course })),
});

test("minCourses counts distinct selected courses across slots", () => {
  const group = node({ minCourses: 2, courses: [course("a"), course("b"), course("c")] });
  const progress = requirementProgress(group, [slot("one", ["a"]), slot("two", ["b"])]);
  assert.equal(progress.selectedCourses, 2);
  assert.equal(progress.complete, true);
});

test("minimum credits must be met independently of course count", () => {
  const group = node({ minCourses: 2, minCredits: 9, courses: [course("a"), course("b")] });
  const progress = requirementProgress(group, [slot("one", ["a"]), slot("two", ["b"])]);
  assert.equal(progress.courseCountMet, true);
  assert.equal(progress.creditMinimumMet, false);
  assert.equal(progress.complete, false);
});

test("open and dismissed slots do not count as completed choice coverage", () => {
  const group = node({ minCourses: 1, courses: [course("a")] });
  const progress = requirementProgress(group, [
    slot("open", ["a"], "OPEN"),
    slot("dismissed", ["a"], "DISMISSED"),
  ]);
  assert.equal(progress.selectedCourses, 0);
  assert.equal(progress.complete, false);
});

test("an ALL branch includes nested ALL courses but not nested ANY choices", () => {
  const group = node({ operator: "ALL", courses: [course("a")], children: [
    node({ id: "all-child", operator: "ALL", courses: [course("b")] }),
    node({ id: "any-child", operator: "ANY", courses: [course("c")] }),
  ] });
  assert.deepEqual(requiredCandidatesFor(group).map((candidate) => candidate.course.id), ["a", "b"]);
});

const statusMap = (entries: Record<string, CourseStatus>) => new Map(Object.entries(entries));

test("courseStatusProgress splits an ALL group's courses into completed, planned, and remaining", () => {
  const group = node({
    operator: "ALL",
    courses: [course("a"), course("b"), course("c")],
  });
  const progress = courseStatusProgress(group, statusMap({ a: "COMPLETED", b: "PLANNED" }));
  assert.deepEqual(progress, { target: 3, completed: 1, planned: 1, remaining: 1 });
});

test("courseStatusProgress caps an ANY group's target at minCourses regardless of listed options", () => {
  const group = node({
    operator: "ANY",
    minCourses: 2,
    courses: [course("a"), course("b"), course("c")],
  });
  const progress = courseStatusProgress(
    group,
    statusMap({ a: "COMPLETED", b: "COMPLETED", c: "COMPLETED" }),
  );
  assert.deepEqual(progress, { target: 2, completed: 2, planned: 0, remaining: 0 });
});

test("courseStatusProgress treats in-progress courses as planned, not completed", () => {
  const group = node({ operator: "ALL", courses: [course("a"), course("b")] });
  const progress = courseStatusProgress(group, statusMap({ a: "IN_PROGRESS" }));
  assert.deepEqual(progress, { target: 2, completed: 0, planned: 1, remaining: 1 });
});

test("overallCourseStatusProgress sums progress across top-level sections", () => {
  const major = node({ id: "major", operator: "ALL", courses: [course("a"), course("b")] });
  const electives = node({ id: "electives", operator: "ANY", minCourses: 1, courses: [course("c"), course("d")] });
  const progress = overallCourseStatusProgress(
    [major, electives],
    statusMap({ a: "COMPLETED", c: "PLANNED" }),
  );
  assert.deepEqual(progress, { target: 3, completed: 1, planned: 1, remaining: 1 });
});
