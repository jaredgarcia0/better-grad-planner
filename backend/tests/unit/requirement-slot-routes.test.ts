import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMocks, resetPrismaMocks } from "../support/prisma-mocks.js";
import { courseFixture, programFixture, requirementFixture } from "../support/fixtures.js";
import { testIds } from "../support/test-ids.js";

vi.mock("../../src/lib/prisma.js", () => ({ prisma: prismaMocks }));

import { app } from "../../src/app.js";

const planId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac";
const slotId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaad";
const cookie = "bgp_session=valid-session";
const plan = {
  id: planId,
  userId: testIds.user,
  programId: testIds.program,
  programs: [{ programId: testIds.program, role: "MAJOR" }],
  startTerm: "fall-2026",
  endTerm: "fall-2026",
  courses: [],
};

describe("requirement-slot mutation route", () => {
  beforeEach(() => {
    resetPrismaMocks();
    prismaMocks.session.findUnique.mockResolvedValue({
      userId: testIds.user,
      user: { id: testIds.user, email: "student@byui.edu" },
      revokedAt: null,
      expiresAt: new Date("2099-01-01"),
    });
    prismaMocks.$transaction.mockImplementation(async (callback) => callback(prismaMocks));
    prismaMocks.degreePlan.findFirst.mockResolvedValue(plan);
    prismaMocks.planRequirementSlot.findFirst.mockResolvedValue({
      id: slotId, planId, requirementId: testIds.requirement, termKey: "fall-2026",
      requirement: requirementFixture(),
    });
    prismaMocks.degreeProgram.findMany.mockResolvedValue([programFixture({ generalEducationProgramId: null })]);
    prismaMocks.academicTerm.findMany.mockResolvedValue([
      { code: "2026-FALL", name: "Fall 2026", startsOn: new Date("2026-09-01") },
    ]);
    prismaMocks.requirementGroup.findMany.mockResolvedValue([{
      id: testIds.requirement,
      parentId: null,
      courses: [{ courseId: testIds.course, creditsOverride: null, course: courseFixture() }],
    }]);
    prismaMocks.plannedCourse.create.mockResolvedValue({
      id: "planned", planId, courseId: testIds.course, termKey: "fall-2026", sequence: 0, notes: null, course: courseFixture(),
    });
    prismaMocks.planRequirementSlot.update.mockResolvedValue({
      id: slotId, planId, requirementId: testIds.requirement, sequence: 0,
      selectedCourseId: testIds.course, status: "SELECTED", source: "AUTO_FILL", termKey: "fall-2026", notes: null,
      requirement: requirementFixture(), selectedCourse: courseFixture(), courseLinks: [{ courseId: testIds.course, course: courseFixture() }],
    });
  });

  it("requires authentication and validates the narrow mutation payload", async () => {
    expect((await request(app).patch(`/api/plans/${planId}/requirement-slots/${slotId}`).send({ selectedCourseId: testIds.course })).status).toBe(401);
    expect((await request(app).patch(`/api/plans/${planId}/requirement-slots/${slotId}`).set("Cookie", cookie).send({ status: "OPEN" })).status).toBe(400);
  });

  it("persists an eligible selection without scheduling while choices remain", async () => {
    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({ selectedCourseId: testIds.course });

    expect(response.status).toBe(200);
    expect(prismaMocks.plannedCourse.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ planId, courseId: testIds.course, termKey: null }),
    }));
    expect(prismaMocks.planRequirementSlot.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: slotId }, data: expect.objectContaining({ selectedCourseId: testIds.course, status: "SELECTED" }),
    }));
    expect(prismaMocks.planCourseDependency.createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
    expect(response.body.data.slot).toMatchObject({ id: slotId, status: "SELECTED", selectedCourseId: testIds.course });
  });

  it.each(["OPEN", "DISMISSED"] as const)("clears selection coverage when a slot becomes %s", async (status) => {
    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({ selectedCourseId: null, status });

    expect(response.status).toBe(200);
    expect(prismaMocks.planRequirementSlotCourse.deleteMany).toHaveBeenCalledWith({ where: { slotId } });
    expect(prismaMocks.planRequirementSlot.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: slotId },
      data: { selectedCourseId: null, status },
    }));
    expect(prismaMocks.plannedCourse.create).not.toHaveBeenCalled();
    expect(prismaMocks.plannedCourse.updateMany).not.toHaveBeenCalled();
  });

  it("schedules the complete selected set only after the final open slot resolves", async () => {
    prismaMocks.planRequirementSlot.count.mockResolvedValue(0);
    prismaMocks.planRequirementSlot.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ courseLinks: [{ course: courseFixture() }] }])
      .mockResolvedValueOnce([]);

    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({ selectedCourseId: testIds.course });

    expect(response.status).toBe(200);
    expect(prismaMocks.plannedCourse.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { planId, courseId: testIds.course },
      data: { termKey: "fall-2026" },
    }));
  });

  it("schedules previously unassigned required courses together with the final slot choice", async () => {
    const requiredCourseId = testIds.secondCourse;
    prismaMocks.degreePlan.findFirst.mockResolvedValue({
      ...plan,
      courses: [{
        courseId: requiredCourseId,
        sequence: 0,
        termKey: null,
        course: courseFixture({ id: requiredCourseId, code: "CS 201" }),
      }],
    });
    prismaMocks.planRequirementSlot.count.mockResolvedValue(0);

    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({ selectedCourseId: testIds.course });

    expect(response.status).toBe(200);
    expect(prismaMocks.plannedCourse.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { planId, courseId: requiredCourseId },
      data: { termKey: "fall-2026" },
    }));
  });

  it("selects an eligible nested ALL bundle atomically and retains every coverage link", async () => {
    const nestedChoiceId = "55555555-5555-4555-8555-555555555557";
    const thirdCourseId = "33333333-3333-4333-8333-333333333335";
    prismaMocks.requirementGroup.findMany.mockResolvedValue([
      { id: testIds.requirement, parentId: null, operator: "ANY", minCourses: 1, maxCourses: null, minCredits: null, maxCredits: null, courses: [] },
      { id: testIds.childRequirement, parentId: testIds.requirement, operator: "ALL", minCourses: null, maxCourses: null, minCredits: null, maxCredits: null, courses: [
        { courseId: testIds.course, creditsOverride: null, course: courseFixture() },
        { courseId: testIds.secondCourse, creditsOverride: null, course: courseFixture({ id: testIds.secondCourse, code: "CS 201" }) },
      ] },
      { id: nestedChoiceId, parentId: testIds.childRequirement, operator: "ANY", minCourses: 1, maxCourses: null, minCredits: null, maxCredits: null, courses: [
        { courseId: thirdCourseId, creditsOverride: null, course: courseFixture({ id: thirdCourseId, code: "CS 301" }) },
      ] },
    ]);
    prismaMocks.plannedCourse.create
      .mockResolvedValueOnce({ id: "first", planId, courseId: testIds.course, termKey: "fall-2026", sequence: 0, notes: null, course: courseFixture() })
      .mockResolvedValueOnce({ id: "second", planId, courseId: testIds.secondCourse, termKey: "fall-2026", sequence: 1, notes: null, course: courseFixture({ id: testIds.secondCourse, code: "CS 201" }) });

    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({
        selectedCourseIds: [testIds.course, testIds.secondCourse],
        selectedRequirementId: testIds.childRequirement,
      });

    expect(response.status).toBe(200);
    expect(prismaMocks.plannedCourse.create).toHaveBeenCalledTimes(2);
    expect(prismaMocks.planRequirementSlotCourse.createMany).toHaveBeenCalledWith({
      data: [
        { slotId, courseId: testIds.course },
        { slotId, courseId: testIds.secondCourse },
      ],
      skipDuplicates: true,
    });
    expect(response.body.data.plannedCourses).toHaveLength(2);
    expect(prismaMocks.planRequirementSlot.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ planId, requirementId: nestedChoiceId, sequence: 0, status: "OPEN" })],
      skipDuplicates: true,
    });
  });

  it("keeps a selected course unassigned when the catalog has no academic terms", async () => {
    prismaMocks.academicTerm.findMany.mockResolvedValue([]);

    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({ selectedCourseId: testIds.course });

    expect(response.status).toBe(200);
    expect(prismaMocks.plannedCourse.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ termKey: null }),
    }));
  });

  it("rejects a course outside the requirement's eligible candidates", async () => {
    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({ selectedCourseId: testIds.secondCourse });

    expect(response.status).toBe(400);
    expect(prismaMocks.plannedCourse.create).not.toHaveBeenCalled();
  });

  it("accepts a valid candidate with an unsatisfied prerequisite without assigning a term", async () => {
    prismaMocks.degreePlan.findFirst.mockResolvedValue({
      ...plan,
      endTerm: "winter-2027",
      courses: [{ courseId: testIds.course, sequence: 0, termKey: "fall-2026", course: { credits: 3 } }],
    });
    prismaMocks.planRequirementSlot.findFirst.mockResolvedValue({
      id: slotId, planId, requirementId: testIds.requirement, termKey: "fall-2026",
      requirement: requirementFixture(),
    });
    prismaMocks.requirementGroup.findMany.mockResolvedValue([{
      id: testIds.requirement,
      parentId: null,
      courses: [{ courseId: testIds.secondCourse, creditsOverride: null, course: courseFixture({ id: testIds.secondCourse }) }],
    }]);
    prismaMocks.academicTerm.findMany.mockResolvedValue([
      { code: "2026-FALL", name: "Fall 2026", startsOn: new Date("2026-09-01") },
      { code: "2027-WINTER", name: "Winter 2027", startsOn: new Date("2027-01-01") },
    ]);
    prismaMocks.coursePrerequisite.findMany.mockResolvedValue([{
      courseId: testIds.secondCourse, prerequisiteCourseId: testIds.course, type: "PREREQUISITE",
    }]);
    prismaMocks.plannedCourse.create.mockResolvedValue({
      id: "planned", planId, courseId: testIds.secondCourse, termKey: "winter-2027", sequence: 1, notes: null,
      course: courseFixture({ id: testIds.secondCourse }),
    });

    const response = await request(app)
      .patch(`/api/plans/${planId}/requirement-slots/${slotId}`)
      .set("Cookie", cookie)
      .send({ selectedCourseId: testIds.secondCourse });

    expect(response.status).toBe(200);
    expect(prismaMocks.plannedCourse.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ courseId: testIds.secondCourse, termKey: null }),
    }));
    expect(prismaMocks.planCourseDependency.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ courseId: testIds.secondCourse, prerequisiteCourseId: testIds.course, status: "SATISFIED" })],
    }));
  });
});
