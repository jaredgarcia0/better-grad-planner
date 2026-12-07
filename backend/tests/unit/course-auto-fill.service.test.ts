import { describe, expect, it } from "vitest";
import {
  resolveCourseAutoFill,
  type CatalogCourse,
  type RequirementNode,
} from "../../src/services/course-auto-fill.service.js";

const ids = {
  major: "44444444-4444-4444-8444-444444444444",
  minor: "44444444-4444-4444-8444-444444444445",
  ge: "44444444-4444-4444-8444-444444444446",
  all: "55555555-5555-4555-8555-555555555555",
  any: "55555555-5555-4555-8555-555555555556",
  nested: "55555555-5555-4555-8555-555555555557",
  a: "33333333-3333-4333-8333-333333333333",
  b: "33333333-3333-4333-8333-333333333334",
  c: "33333333-3333-4333-8333-333333333335",
  d: "33333333-3333-4333-8333-333333333336",
};

const course = (id: string, code: string, active = true): CatalogCourse => ({ id, code, title: code, credits: 3, active });
const node = (overrides: Partial<RequirementNode> = {}): RequirementNode => ({
  id: ids.all, programId: ids.major, name: "Core", operator: "ALL", courses: [], children: [], ...overrides,
});
const input = (roots: RequirementNode[], overrides: Record<string, unknown> = {}) => ({
  programs: [{ id: ids.major, role: "MAJOR" as const, degreeType: "BACHELOR" as const }],
  requirementTrees: new Map([[ids.major, roots]]),
  ...overrides,
});

describe("resolveCourseAutoFill", () => {
  it("rejects duplicate selections and catalog types that do not match their roles", () => {
    const proposal = resolveCourseAutoFill({
      programs: [
        { id: ids.major, role: "MAJOR", degreeType: "MINOR" },
        { id: ids.major, role: "MINOR", degreeType: "MINOR" },
      ],
      requirementTrees: new Map(),
    });

    expect(proposal.unresolved).toEqual([expect.objectContaining({ code: "INVALID_PROGRAM_SELECTION" })]);
  });

  it("adds all unambiguous ALL courses and keeps every coverage association", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ courses: [{ course: course(ids.a, "CS 101") }], children: [
        node({ id: ids.nested, courses: [{ course: course(ids.b, "CS 201") }] }),
      ] }),
    ]));

    expect(proposal.requiredCourses.map((item) => item.course.id)).toEqual([ids.a, ids.b]);
    expect(proposal.unresolved).toEqual([]);
  });

  it("creates one slot by default and honors minCourses without choosing candidates", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ id: ids.any, name: "Electives", operator: "ANY", minCourses: 2,
        courses: [{ course: course(ids.a, "A") }, { course: course(ids.b, "B") }, { course: course(ids.c, "C") }] }),
    ]));

    expect(proposal.requiredCourses).toEqual([]);
    expect(proposal.slots.map((slot) => slot.sequence)).toEqual([0, 1]);
    expect(proposal.slots[0]).toMatchObject({ requirementId: ids.any, requiredCount: 2 });
    expect(proposal.slots[0]!.candidates.map((candidate) => candidate.course.id)).toEqual([ids.a, ids.b, ids.c]);
  });

  it("creates enough slots to make a known minimum-credit requirement achievable", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ id: ids.any, name: "Credit electives", operator: "ANY", minCredits: 8,
        courses: [
          { course: { ...course(ids.a, "A"), credits: 4 } },
          { course: { ...course(ids.b, "B"), credits: 3 } },
          { course: { ...course(ids.c, "C"), credits: 3 } },
        ] }),
    ]));

    expect(proposal.slots).toHaveLength(3);
    expect(proposal.slots[0]).toMatchObject({ requiredCount: 3, minCredits: 8 });
  });

  it("uses the actual credits of an existing low-credit choice when calculating remaining slots", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ id: ids.any, name: "Credit electives", operator: "ANY", minCredits: 8,
        courses: [
          { course: { ...course(ids.a, "A"), credits: 1 } },
          { course: { ...course(ids.b, "B"), credits: 4 } },
          { course: { ...course(ids.c, "C"), credits: 4 } },
        ] }),
    ], { existingCourseIds: [ids.a] }));

    expect(proposal.slots).toHaveLength(2);
    expect(proposal.existingCourseIds).toEqual([ids.a]);
  });

  it("evaluates nested ANY groups independently", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ id: ids.any, operator: "ANY", minCourses: 2, courses: [{ course: course(ids.a, "A") }], children: [
        node({ id: ids.nested, operator: "ANY", minCourses: 2,
          courses: [{ course: course(ids.b, "B") }, { course: course(ids.c, "C") }] }),
      ] }),
    ]));

    expect(proposal.slots.filter((slot) => slot.requirementId === ids.any)).toHaveLength(2);
    expect(proposal.slots.filter((slot) => slot.requirementId === ids.nested)).toHaveLength(2);
  });

  it("keeps an ALL branch under ANY as a student-selected bundle", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ id: ids.any, operator: "ANY", children: [
        node({ id: ids.nested, operator: "ALL", courses: [
          { course: course(ids.a, "A") },
          { course: course(ids.b, "B") },
        ] }),
      ] }),
    ]));

    expect(proposal.requiredCourses).toEqual([]);
    expect(proposal.slots).toHaveLength(1);
    expect(proposal.slots[0]!.candidates.map((candidate) => candidate.course.id)).toEqual([ids.a, ids.b]);
  });

  it("uses an existing planned candidate and existing open slot to make reruns idempotent", () => {
    const choice = node({ id: ids.any, operator: "ANY", minCourses: 2,
      courses: [{ course: course(ids.a, "A") }, { course: course(ids.b, "B") }] });
    const proposal = resolveCourseAutoFill(input([choice], {
      existingCourseIds: [ids.a],
      existingSlots: [{ requirementId: ids.any, sequence: 7, status: "OPEN" as const }],
    }));

    expect(proposal.slots).toEqual([]);
    expect(proposal.existingCourseIds).toEqual([ids.a]);
  });

  it("deduplicates real courses across major, minor, and catalog-selected GE", () => {
    const majorRoot = node({ courses: [{ course: course(ids.a, "Shared") }] });
    const minorRoot = node({ id: ids.nested, programId: ids.minor, courses: [{ course: course(ids.a, "Shared") }, { course: course(ids.b, "Minor") }] });
    const geRoot = node({ id: ids.any, programId: ids.ge, operator: "ANY", courses: [{ course: course(ids.c, "GE") }] });
    const proposal = resolveCourseAutoFill({
      programs: [
        { id: ids.major, role: "MAJOR", degreeType: "BACHELOR", generalEducationProgramId: ids.ge },
        { id: ids.minor, role: "MINOR", degreeType: "MINOR" },
      ],
      requirementTrees: new Map([[ids.major, [majorRoot]], [ids.minor, [minorRoot]], [ids.ge, [geRoot]]]),
    });

    expect(proposal.requiredCourses.map((item) => item.course.id)).toEqual([ids.a, ids.b]);
    expect(proposal.requiredCourses[0]!.requirementIds).toEqual([ids.all, ids.nested]);
    expect(proposal.slots).toHaveLength(1);
  });

  it("reports malformed, inactive, and candidate-less requirements instead of guessing", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ courses: [{ course: course(ids.a, "Inactive", false) }] }),
      node({ id: ids.any, operator: "ANY", minCourses: 3, maxCourses: 2, courses: [{ course: course(ids.b, "B") }] }),
      node({ id: ids.nested, operator: "ANY", courses: [] }),
    ]));

    expect(proposal.unresolved.map((issue) => issue.code)).toEqual([
      "INACTIVE_REQUIRED_COURSE", "INVALID_CARDINALITY", "NO_ELIGIBLE_CANDIDATES",
    ]);
  });

  it("rejects proposals over the configured safety limit", () => {
    const proposal = resolveCourseAutoFill(input([
      node({ courses: [{ course: course(ids.a, "A") }, { course: course(ids.b, "B") }] }),
    ], { maximumItems: 1 }));

    expect(proposal.requiredCourses).toEqual([]);
    expect(proposal.unresolved.at(-1)?.code).toBe("ITEM_LIMIT_EXCEEDED");
  });
});
