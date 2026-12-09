import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMocks, resetPrismaMocks } from "../support/prisma-mocks.js";
import { courseFixture, programFixture, requirementFixture } from "../support/fixtures.js";
import { testIds } from "../support/test-ids.js";

vi.mock("../../src/lib/prisma.js", () => ({ prisma: prismaMocks }));

import { app } from "../../src/app.js";

const planId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac";
const cookie = "bgp_session=valid-session";
const selectedPrograms = [{ programId: testIds.program, role: "MAJOR" }];
const plan = (overrides: Record<string, unknown> = {}) => ({
  id: planId,
  userId: testIds.user,
  programId: testIds.program,
  programs: selectedPrograms,
  courses: [],
  requirementSlots: [],
  ...overrides,
});
const requiredGroup = (overrides: Record<string, unknown> = {}) => ({
  ...requirementFixture(),
  operator: "ALL",
  minCourses: null,
  maxCourses: null,
  minCredits: null,
  maxCredits: null,
  courses: [{ minGrade: null, creditsOverride: null, course: courseFixture() }],
  ...overrides,
});

describe("course auto-fill routes", () => {
  beforeEach(() => {
    resetPrismaMocks();
    prismaMocks.session.findUnique.mockResolvedValue({
      userId: testIds.user,
      user: { id: testIds.user, email: "student@byui.edu" },
      revokedAt: null,
      expiresAt: new Date("2099-01-01"),
    });
    prismaMocks.degreePlan.findFirst.mockResolvedValue(plan());
    prismaMocks.degreeProgram.findMany.mockResolvedValue([programFixture({ generalEducationProgramId: null })]);
    prismaMocks.requirementGroup.findMany.mockResolvedValue([requiredGroup()]);
    prismaMocks.academicTerm.findMany.mockResolvedValue([{ code: "2026-FALL", name: "Fall 2026", startsOn: new Date("2026-09-01") }]);
    prismaMocks.$transaction.mockImplementation(async (callback) => callback(prismaMocks));
    prismaMocks.degreePlan.findUniqueOrThrow.mockResolvedValue({
      ...plan(),
      program: programFixture(),
      courses: [{ id: "generated", courseId: testIds.course, termKey: "fall-2026", term: null, course: courseFixture() }],
      requirementSlots: [],
    });
  });

  it("requires authentication and validates IDs/body before previewing", async () => {
    expect((await request(app).post(`/api/plans/${planId}/auto-fill/preview`).send({})).status).toBe(401);
    expect((await request(app).post("/api/plans/invalid/auto-fill/preview").set("Cookie", cookie).send({})).status).toBe(400);
    expect((await request(app).post(`/api/plans/${planId}/auto-fill/preview`).set("Cookie", cookie).send({ unexpected: true })).status).toBe(400);
    expect(prismaMocks.degreePlan.findFirst).not.toHaveBeenCalled();
  });

  it("returns a read-only proposal with required courses and choice slots", async () => {
    prismaMocks.requirementGroup.findMany.mockResolvedValue([
      requiredGroup(),
      requiredGroup({
        id: testIds.childRequirement,
        name: "Choose one",
        operator: "ANY",
        minCourses: 1,
        courses: [{ minGrade: "C", creditsOverride: null, course: courseFixture({ id: testIds.secondCourse, code: "CS 201" }) }],
      }),
    ]);

    const response = await request(app).post(`/api/plans/${planId}/auto-fill/preview`).set("Cookie", cookie).send({});

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      requiredCourses: [{ course: { id: testIds.course }, requirementIds: [testIds.requirement] }],
      slots: [{ requirementId: testIds.childRequirement, sequence: 0, candidates: [{ course: { id: testIds.secondCourse } }] }],
      existingCourseIds: [],
      unresolved: [],
    });
    expect(prismaMocks.$transaction).not.toHaveBeenCalled();
    expect(prismaMocks.plannedCourse.createMany).not.toHaveBeenCalled();
  });

  it("reports retained slots from no-longer-selected programs for review", async () => {
    const oldProgramId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const oldRequirementId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    prismaMocks.degreePlan.findFirst.mockResolvedValue(plan({
      requirementSlots: [{
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        requirementId: oldRequirementId,
        sequence: 0,
        status: "SELECTED",
        selectedCourseId: testIds.course,
        requirement: { name: "Former minor elective", programId: oldProgramId },
      }],
    }));

    const response = await request(app).post(`/api/plans/${planId}/auto-fill/preview`).set("Cookie", cookie).send({});

    expect(response.status).toBe(200);
    expect(response.body.data.staleSlots).toEqual([{
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      requirementId: oldRequirementId,
      sequence: 0,
      requirementName: "Former minor elective",
      programId: oldProgramId,
      status: "SELECTED",
    }]);
  });

  it("applies missing courses and slots in one serializable transaction without replacing user work", async () => {
    prismaMocks.requirementGroup.findMany.mockResolvedValue([
      requiredGroup(),
      requiredGroup({
        id: testIds.childRequirement,
        name: "Elective",
        operator: "ANY",
        minCourses: 1,
        courses: [{ minGrade: null, creditsOverride: null, course: courseFixture({ id: testIds.secondCourse }) }],
      }),
    ]);
    prismaMocks.degreePlan.findFirst.mockResolvedValue(plan({
      courses: [{ courseId: testIds.secondCourse, sequence: 4, termKey: "", course: courseFixture({ id: testIds.secondCourse }) }],
      requirementSlots: [],
    }));

    const response = await request(app).post(`/api/plans/${planId}/auto-fill`).set("Cookie", cookie).send({});

    expect(response.status).toBe(200);
    expect(prismaMocks.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
    expect(prismaMocks.plannedCourse.createMany).toHaveBeenCalledWith({
      data: [{ planId, courseId: testIds.course, sequence: 5, termKey: "fall-2026" }],
      skipDuplicates: true,
    });
    // The already planned elective satisfies its choice group, so no duplicate slot is created.
    expect(prismaMocks.planRequirementSlot.createMany).not.toHaveBeenCalled();
    expect(response.body).toMatchObject({ data: { id: planId, courses: [{ courseId: testIds.course, termKey: "fall-2026" }] } });
  });

  it("rejects a confirmation whose preview token is stale before writing", async () => {
    prismaMocks.degreePlan.findFirst.mockResolvedValue(plan({
      updatedAt: new Date("2026-12-08T01:00:00.000Z"),
    }));

    const response = await request(app)
      .post(`/api/plans/${planId}/auto-fill`)
      .set("Cookie", cookie)
      .send({ expectedVersion: "2026-12-08T00:00:00.000Z" });

    expect(response.status).toBe(409);
    expect(prismaMocks.plannedCourse.createMany).not.toHaveBeenCalled();
    expect(prismaMocks.planRequirementSlot.createMany).not.toHaveBeenCalled();
    expect(prismaMocks.planCourseDependency.createMany).not.toHaveBeenCalled();
  });

  it("preserves manually placed courses and their notes while applying generated work", async () => {
    const manualCourseId = "33333333-3333-4333-8333-333333333335";
    prismaMocks.degreePlan.findFirst.mockResolvedValue(plan({
      courses: [{
        courseId: manualCourseId,
        sequence: 4,
        termKey: "winter-2027",
        notes: "Keep this section.",
        course: courseFixture({ id: manualCourseId, code: "MATH 108" }),
      }],
    }));

    const response = await request(app).post(`/api/plans/${planId}/auto-fill`).set("Cookie", cookie).send({});

    expect(response.status).toBe(200);
    expect(prismaMocks.plannedCourse.createMany).toHaveBeenCalledWith({
      data: [{ planId, courseId: testIds.course, sequence: 5, termKey: "fall-2026" }],
      skipDuplicates: true,
    });
    expect(prismaMocks.plannedCourse.updateMany).not.toHaveBeenCalled();
    expect(prismaMocks.plannedCourse.deleteMany).not.toHaveBeenCalled();
  });

  it("returns 404 for another user's plan before catalog reads or writes", async () => {
    prismaMocks.degreePlan.findFirst.mockResolvedValue(null);

    const response = await request(app).post(`/api/plans/${planId}/auto-fill`).set("Cookie", cookie).send({});

    expect(response.status).toBe(404);
    expect(prismaMocks.degreeProgram.findMany).not.toHaveBeenCalled();
    expect(prismaMocks.plannedCourse.createMany).not.toHaveBeenCalled();
  });

  it("retries serialization conflicts", async () => {
    prismaMocks.$transaction.mockRejectedValueOnce({ code: "P2034" });

    expect((await request(app).post(`/api/plans/${planId}/auto-fill`).set("Cookie", cookie).send({})).status).toBe(200);
    expect(prismaMocks.$transaction).toHaveBeenCalledTimes(2);
  });
});
