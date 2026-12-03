# Course Auto-Fill Implementation Plan

## Goal

Add an **Auto-fill courses** action to a class planner. Given the plan's currently selected major, minor, certificate, and the major's catalog-selected general education program, the action should:

1. add every course that is unambiguously required;
2. create visible, editable placeholders for requirement groups where the student must choose one or more courses;
3. schedule required courses and open placeholders into valid semesters; and
4. leave existing planning work intact, including term placement, manually added courses, and choices already made.

This plan is based on the current catalog and workspace implementation in this repository. The current requirement API exposes nested `RequirementNode` trees, where `operator: ALL` means all children are required and `operator: ANY` means a choice is required. The catalog seed also stores a major's general-education relationship in `DegreeProgram.generalEducationProgramId`, rather than as ordinary major requirements.

## Current implementation constraints

- `RequirementsPanel` loads each selected program's requirement tree and separately loads general education for the major with `getMajorGeneralEducation`.
- The frontend currently treats a planned course as a `Course & { termId: string }`; there is no representation for an unfilled requirement slot.
- `PlannedCourse` requires a real `courseId`, has a unique `(planId, courseId)` constraint, and has no requirement-group reference.
- `DegreePlan.programs` is JSON containing the selected program IDs and roles. The backend validates that there is exactly one major and that additional programs match `MINOR` or `CERTIFICATE` catalog types.
- `savePlanWorkspace` replaces the submitted course snapshot transactionally and rejects duplicate course IDs. This is a good persistence boundary for auto-fill, but the request schema currently cannot carry placeholders.
- The planner supports an empty term key in the workspace schema, while the frontend's `PlannedCourse` type currently assumes a string term ID. Auto-fill must assign generated work to valid terms; empty terms remain relevant only for legacy/manual items or an explicitly reported scheduling conflict.
- A course may appear in multiple requirement groups, so deduplication must be separate from requirement coverage. One course should be added only once, while the UI may show that it satisfies multiple groups.
- `RequirementGroup.minCourses` already exists in the Prisma schema and catalog seed model, but the current feature does not yet treat it as a persisted selection cardinality for `ANY` groups. The implementation must make that meaning explicit and verify it end to end.

## Confirmed product decisions

The initial product semantics for requirement slots are confirmed as follows:

- Nested `ANY` groups follow the relevant outer group's `minCourses` rule just like any other `ANY` group; nesting must not force an arbitrary one-slot interpretation. Any constraints belonging to the nested group still apply when that group is evaluated.
- An existing planned course may satisfy a choice group without creating a new slot for that group.
- A user may manually dismiss an open slot when they intend to satisfy the requirement elsewhere. Dismissal must remain visible as an explicit slot state rather than deleting the requirement record.
- Cross-crediting is allowed. One real course may satisfy multiple requirement groups, so the implementation must preserve multiple requirement associations while keeping only one planned-course record.

These decisions establish the contract for the resolver, slot persistence model, preview copy, and candidate-selection UI.

## Recommended product behavior

### Entry point

Add an **Auto-fill courses** button to the planner/requirements area. It should be available only when a plan is open and its selected programs have loaded. The button should show a confirmation or preview when the operation would add or change a substantial number of items.

The preview should report:

- required courses to be added;
- choice placeholders to be created;
- courses already present and therefore skipped;
- requirements that could not be interpreted or whose catalog data is incomplete; and
- any existing choices that will be preserved.

The user then confirms **Add to plan**. Auto-fill must be repeatable and idempotent: running it again should not duplicate courses or create duplicate placeholders.

### Required courses

Add a course when the requirement tree proves that the course is required:

- a course directly listed in an `ALL` group with no alternative semantics;
- courses in an `ALL` child group under another required `ALL` path; and
- all courses required by the resolved general-education tree.

Do not choose a course merely because it is the first item in an `ANY` group, because that would make an arbitrary academic decision for the student.

### Choice placeholders

For each unresolved choice group, create one or more placeholders based on the group constraints:

- `ANY` uses `minCourses` when present, otherwise one slot;
- if `minCourses` is greater than the number of selected courses, create the difference;
- a required credit-only choice creates the smallest number of slots whose available course-credit capacity can meet `minCredits`; when the catalog cannot prove that count, create one slot and mark the credit requirement for user resolution;
- `maxCourses` and `maxCredits` constrain the choices but do not cause auto-fill to select courses;
- nested groups are evaluated independently, preserving each group's name and description so the placeholder explains what the student must choose.

The placeholder should display the eligible courses from that requirement group, including code, title, credits, minimum grade, and any credit override. Selecting a candidate should replace the placeholder with a real planned course while retaining the requirement-slot association. The user must also be able to clear a selection, select a different candidate, or delete an unnecessary placeholder when the requirement is intentionally handled elsewhere.

### Semester scheduling

Auto-fill must schedule generated work into the plan's valid semester range. It must not merely add unscheduled courses and require the user to place every item manually.

Use these scheduling rules:

- A semester may never exceed **18 planned credits**. This is a hard limit for auto-fill.
- Prefer **12–15 credits per semester**. This is an optimization target, not a completion blocker; a final or prerequisite-constrained semester may be below 12.
- Only assign courses to terms between `startTerm` and `endTerm`. If a boundary is empty, use the planner's open-ended term list on that side.
- Preserve existing term assignments. Existing courses count toward each semester's 18-credit capacity and must not be moved by auto-fill.
- An open placeholder may be assigned to a valid semester as a zero-credit planning commitment, but it must not inflate credit totals. When a candidate is chosen, replace the commitment with the candidate's effective credits and revalidate/reschedule if needed.
- If a placeholder's candidates have known credits, reserve the maximum candidate credit for capacity planning. If credits differ or are unavailable, mark the assignment provisional and revalidate after selection.
- If the term range cannot fit all required work under the 18-credit cap, return a clear conflict explaining whether extending `endTerm`, changing existing placements, or reducing choices is needed. Never silently exceed the cap.

#### Prerequisite-aware ordering

At minimum, required courses must be scheduled after their required prerequisites. Before assigning terms, load the prerequisite graph for all auto-filled required courses and recursively include required prerequisites that are not already completed or planned. Distinguish prerequisite alternatives using the catalog's `groupNumber` and `isAlternative` fields; do not require every course in an alternative group.

Build a dependency graph and topologically order it. Assign each course no earlier than the term after its latest prerequisite term, unless the catalog explicitly marks the relationship as a same-term corequisite. Detect cycles and unresolved prerequisite references and return them as warnings/conflicts rather than producing an invalid schedule.

Completed and transfer coursework should satisfy prerequisite edges when those records are available. The current frontend prerequisite check only reports warnings for courses already in the plan, so the auto-fill service must calculate placement explicitly and must not rely on that UI warning pass.

For placeholders, use the union of prerequisite constraints for eligible candidates to calculate a conservative earliest term. If candidates have incompatible prerequisite paths, schedule the placeholder no earlier than the latest safe term and explain that choosing a candidate may require moving it. Once a candidate is selected, rerun prerequisite validation and the semester-capacity allocator.

#### Scheduling algorithm

Implement scheduling as a deterministic service after requirement resolution:

1. Build the valid ordered term list from the plan's semester range.
2. Seed each term's credit load with existing planned courses; exclude open placeholders from credit totals and track their reserved candidate capacity separately.
3. Add missing prerequisite courses needed by required auto-filled courses, unless they are already completed, transferred, or planned.
4. Topologically sort required courses and calculate each course's earliest legal term.
5. Place courses with an earliest-feasible best-fit strategy that keeps each term near 12–15 credits while respecting the 18-credit cap and prerequisite dates.
6. Assign open placeholders to the earliest valid terms that leave capacity for their possible candidates and do not create a prerequisite conflict. Store the assignment as provisional.
7. Run a final pass verifying every required course, selected candidate, prerequisite edge, term boundary, and credit total. Return an explanation containing each assignment and any reason for later placement.

The result should include `termKey` for every generated real course and every placeholder/slot. Auto-fill should return no empty term unless it reports a scheduling conflict; empty terms remain valid only for intentionally unscheduled legacy/manual items.

### Overlap and preservation rules

- Deduplicate real courses by course ID across major, GE, minor, and certificate requirements.
- Prefer a real course already in the plan over creating a new placeholder for a group it can satisfy.
- Never remove manually added courses, existing planned courses, or existing user-selected choice courses during auto-fill.
- If a selected course satisfies multiple groups, show all applicable requirement badges rather than adding it multiple times.
- If a requirement group cannot be mapped safely, retain the data as an unresolved requirement and report it in the preview/result; do not guess.

## Data model changes

Introduce normalized requirement-slot records rather than encoding placeholders in the existing course JSON or inventing fake catalog courses.

### Suggested Prisma model

```prisma
model PlanRequirementSlot {
  id             String           @id @default(uuid()) @db.Uuid
  planId         String           @db.Uuid
  requirementId  String           @db.Uuid
  sequence       Int              @default(0)
  selectedCourseId String?        @db.Uuid
  status         RequirementSlotStatus @default(OPEN)
  source         RequirementSlotSource @default(AUTO_FILL)
  notes          String?
  plan           DegreePlan       @relation(fields: [planId], references: [id], onDelete: Cascade)
  requirement    RequirementGroup @relation(fields: [requirementId], references: [id], onDelete: Cascade)
  selectedCourse Course?          @relation(fields: [selectedCourseId], references: [id], onDelete: SetNull)

  @@unique([planId, requirementId, sequence])
  @@index([planId, status])
}
```

Add `RequirementSlotStatus` values such as `OPEN`, `SELECTED`, and `DISMISSED`, plus the inverse Prisma relations. Keep `PlannedCourse` as the single source for schedule placement, but add an optional association table or nullable `requirementSlotId` on `PlannedCourse` so a selected course can be tied to its slot. Because one course can satisfy multiple requirements, an association table (`PlanRequirementSlotCourse`) is safer than a single foreign key if cross-crediting must be represented explicitly.

The migration must preserve current plans. Existing planned courses should remain valid with no slot association. Auto-fill should create slots and planned courses in one transaction.

### Choice-count schema update

Some majors require more than one course from an alternative list. For example, an `ANY` requirement may list six possible courses but require the student to take two. The database must preserve that number instead of forcing auto-fill to infer one course from the list.

The current `RequirementGroup` model already has the appropriate nullable field:

```prisma
minCourses Int?
```

Formalize it as the required selection count for an `ANY` selector:

- `operator = ANY` and `minCourses = 2` means “select at least two courses from this group's possible courses”;
- `operator = ANY` with a null `minCourses` retains the backward-compatible default of one course;
- `maxCourses`, when present, remains the upper bound and must not be lower than `minCourses`; and
- the resolver must create two open slots for the first case, not one slot and not two arbitrary courses.

Add a catalog migration/verification step for environments that do not yet contain `RequirementGroup.minCourses`. The migration should add the nullable integer column, preserve existing rows as null, and add checks equivalent to:

```sql
CHECK ("minCourses" IS NULL OR "minCourses" >= 1)
CHECK ("maxCourses" IS NULL OR "maxCourses" >= 1)
CHECK ("minCourses" IS NULL OR "maxCourses" IS NULL OR "minCourses" <= "maxCourses")
```

Update all catalog ingestion and API paths as part of this schema work:

1. keep `minCourses` in `RequirementGroupData` in `backend/prisma/seed.ts`;
2. read the source catalog's “take N of these choices” value into `minCourses` instead of dropping it;
3. include `minCourses` in requirement-tree responses and frontend `RequirementNode` types;
4. validate it as a positive integer in the catalog schemas, including `minCourses <= maxCourses` when both are present; and
5. add migration/seed tests proving that an `ANY` group requiring two courses round-trips as `minCourses: 2`.

Do not add a separate `selectionCount` column unless the catalog later needs to distinguish “minimum courses” from another independent minimum. A second count field would create ambiguity for the resolver and requirements UI.

## Backend implementation

### 1. Extract a requirement resolver

Create a service, for example `backend/src/services/course-auto-fill.service.ts`, with pure functions that accept requirement trees plus selected program/GE data and return an auto-fill proposal:

```ts
type AutoFillProposal = {
  requiredCourses: ProposedCourse[];
  slots: ProposedRequirementSlot[];
  existingCourseIds: string[];
  unresolved: UnresolvedRequirement[];
};
```

The resolver should:

1. load the selected program IDs from the request or plan;
2. validate the same role/program rules used by `savePlanWorkspace`;
3. load all requirement groups and links in one catalog query per program, including nested parent relationships and course summaries;
4. resolve the major's `generalEducationProgramId` and include that tree exactly once;
5. normalize each tree into required paths and choice groups;
6. use stable keys based on `requirementId` and slot sequence;
7. deduplicate required courses while retaining all satisfying requirement IDs; and
8. compare the proposal with the current plan and existing slots to make the result idempotent.

After requirement resolution, the service must run the deterministic semester scheduler described above. The proposal should include assignments, per-term credit totals, prerequisite edges, and conflicts/warnings—not only course IDs and slots. The resolver should be unit-testable without React or HTTP. It should explicitly document how it handles missing `minCourses`, credit-only groups, nested `ANY` groups, duplicate catalog links, inactive courses, malformed requirement trees, prerequisite alternatives/cycles, and schedules that cannot fit under 18 credits.

### 2. Add a preview/apply API

Recommended routes:

- `POST /api/plans/:planId/auto-fill/preview` — authenticated, read-only proposal;
- `POST /api/plans/:planId/auto-fill` — authenticated, validates a proposal confirmation and applies it transactionally.

The apply request should include the selected program combination and an explicit choice policy/version so the backend—not only the browser—can verify what was previewed. A simpler first version may accept the plan's current workspace metadata and recompute the proposal immediately, but the response should still return the complete updated workspace.

Both routes must verify plan ownership. The apply operation should use the same serializable transaction/retry pattern as `savePlanWorkspace` and should:

- re-read the plan's selected programs;
- recompute requirements from catalog data;
- insert missing slots using stable requirement/sequence keys;
- insert missing required courses while respecting `@@unique([planId, courseId])`;
- persist generated `termKey` values for required courses and placeholder slots, after validating the 18-credit cap and prerequisite order;
- associate selected slot courses without creating duplicates;
- preserve terms, notes, dashboard layout, and manually added courses; and
- return the updated plan, slots, and an unresolved/warning summary.

### 3. Add targeted requirement-slot mutations

Do **not** save a selected candidate by replacing the entire plan workspace. A candidate click changes one slot and may add one planned course; routing it through a whole-workspace snapshot makes the UI wait behind unrelated queued saves and makes the database revalidate, rewrite, and reload every course and slot in the plan.

Add authenticated, ownership-checked endpoints such as:

- `PATCH /api/plans/:planId/requirement-slots/:slotId` — select a candidate, clear a selection, or mark a slot `DISMISSED`/`OPEN`;
- optionally, `POST /api/plans/:planId/requirement-slots/:slotId/select` if a separate action-specific route is clearer.

The request must contain only the intended state transition (`selectedCourseId` or status), plus a plan/slot version or `updatedAt` value for conflict detection. The server must validate that the slot belongs to the plan and user, its requirement still belongs to a selected program or the major's GE program, and the selected course is eligible for that requirement. It must then, in one short transaction:

1. revalidate prerequisite, term-boundary, and 18-credit-cap consequences for the selected course;
2. add the course only when it is not already planned;
3. update only the addressed slot and its coverage association; and
4. return the changed course, slot, any scheduling adjustment, and a conflict/warning summary.

Do not delete and rebuild coverage associations for every slot, update every planned course, or reload the complete workspace for this operation. The existing snapshot workspace endpoint remains appropriate for broad edits such as plan details, bulk moves, and dashboard layout changes.

### 4. Add response and validation types

Update `frontend/src/api/client.ts` types and backend schemas for:

- requirement slot summaries;
- candidate courses and requirement metadata;
- auto-fill preview/result payloads; and
- a nullable/empty term key for unscheduled auto-filled courses.

Keep UUID, role, duplicate, ownership, and course-existence validation on the backend. Cap the number of generated slots/courses using a server-side limit consistent with the existing workspace maximum of 500 courses.

## Frontend implementation

### 1. Add a shared auto-fill hook/service

Add an API wrapper and a hook near the planner state, rather than embedding the algorithm in `RequirementsPanel`. The hook should expose `preview`, `apply`, `loading`, `error`, and result state. It should use the existing workspace queue so an auto-fill apply cannot race with a course move, note save, or plan edit.

Candidate selection, clearing, dismissal, and reopening must use the targeted slot endpoint rather than the workspace queue's full snapshot save. Update the local course/slot state optimistically, disable only the addressed slot while its request is pending, and roll back that one change if the server rejects it. A conflict response should refresh only the affected slot/course data or prompt the user to reload; it must not make the modal appear frozen behind unrelated workspace writes.

The active program input should come from `getPlanPrograms(activePlan)`, which already includes major, minor, and certificate roles. The UI should not infer GE from the visible tabs; the backend/catalog relationship is authoritative.

### 2. Show the preview and result

Add a modal or inline confirmation panel with separate sections for:

- “Will add” required courses;
- “Needs your choice” placeholders and candidate counts;
- “Already in your plan” items; and
- warnings/unresolved requirements.

After apply, refresh the active plan from the returned snapshot or update the workspace state atomically. Display a success message with counts and make unresolved slots easy to find.

### 3. Render placeholders in the planner

Extend `PlanBoard` or add a requirement-slots widget to render open slots in an “Unscheduled requirements” area. A slot should have:

- requirement name and program label;
- required count/credit summary;
- an **Choose course** control;
- candidate search/filter and course details;
- a **Remove choice**/clear action; and
- optional scheduling once a real course is selected.

Do not render an open slot as a fake `Course`, because current course search, prerequisite checks, credit totals, and drag/drop code all assume a real course ID. Planned-course totals should count selected real courses only; the UI should separately report unresolved requirement slots.

Update `RequirementsPanel` so it marks required courses as planned and shows the slot state for choices. Its current drag-and-drop behavior can remain for manual placement, while auto-fill uses the same `requestCoursePlacement` flow for newly added courses.

### 4. Handle plan edits

When the major/minor/certificate combination changes, do not silently mutate the plan. Mark existing slots whose requirement IDs no longer apply as stale and prompt the user to review them. On the next auto-fill preview, show:

- new requirements;
- requirements no longer covered;
- courses that remain in the plan but are no longer tied to a selected program; and
- slots that can be safely reused.

This avoids deleting user work when a program is changed.

## Testing plan

### Resolver unit tests

Add tests for:

- flat `ALL` groups adding every course;
- `ANY` groups creating one slot by default;
- `ANY` groups with `minCourses: 2` creating two slots;
- nested `ALL` + `ANY` trees;
- `minCredits` and `maxCredits` behavior;
- duplicate courses appearing in multiple programs/groups;
- major plus catalog-selected GE;
- minor and certificate requirements;
- existing courses and slots making a second run a no-op;
- scheduling required courses into valid terms with a hard 18-credit cap and a 12–15-credit preference;
- prerequisite topological ordering, already-completed prerequisite satisfaction, alternative prerequisite groups, and cycle detection;
- placeholder scheduling with provisional candidate-credit reservations and revalidation after selection;
- an impossible term range producing a conflict instead of an over-cap schedule;
- unsatisfied or malformed groups producing warnings instead of guesses; and
- the 500-item safety limit.

### Backend route/service tests

Extend the existing plan workspace tests and add auto-fill route tests for:

- unauthenticated access;
- a plan owned by another user;
- invalid program roles or missing programs;
- preview output;
- transactional insertion of courses and slots;
- preservation of existing term keys and notes;
- rollback when one catalog reference is invalid; and
- concurrent auto-fill requests producing one consistent result.

Add targeted slot-mutation tests for candidate eligibility, ownership, duplicate-course reuse/cross-crediting, clear/dismiss/reopen transitions, prerequisite or capacity conflicts, stale-version conflicts, and a guarantee that selecting one slot does not rewrite unrelated planned courses or slot associations.

### Frontend tests

Add model/component tests for:

- preview counts and warning rendering;
- confirmation/cancellation;
- rendering and selecting a placeholder candidate;
- clearing/replacing a selected candidate;
- optimistic slot selection with a pending/error rollback state;
- no duplicate planned course after repeated auto-fill;
- preserving manual courses and their terms; and
- disabled/loading/error states.

### Manual acceptance checks

Verify a real catalog combination with required courses and multiple elective groups:

1. create a plan with a major, minor, and certificate;
2. run preview and confirm GE appears once;
3. apply and verify required courses are assigned to valid semesters rather than left unscheduled or assigned arbitrarily;
4. select a candidate in each placeholder and schedule it;
5. verify no semester exceeds 18 credits and that the allocator prefers 12–15 where feasible;
6. verify required prerequisites are scheduled before dependent courses;
7. run auto-fill again and confirm no duplicates or extra slots;
8. change the minor and confirm stale requirements are surfaced without deleting courses; and
9. reload as both guest and authenticated user to verify persistence behavior.

## Suggested delivery sequence

1. Product semantics confirmed: nested `ANY` groups use their own effective `minCourses`, existing courses can satisfy choices, users can dismiss slots, and cross-crediting is allowed. Credit-only behavior remains the only product edge case requiring separate confirmation.
2. **First implementation slice — slot persistence groundwork (implemented):** Prisma slot model/enums and migration, cross-credit associations, workspace/API types, transactional slot persistence, and migration/workspace tests are in place while preserving existing plans and courses. The migration still needs to be deployed to each target database.
3. Implement and unit-test the pure resolver against fixture requirement trees.
4. Add backend preview/apply service and routes, including transaction and ownership checks.
5. Add the targeted requirement-slot mutation endpoint and its short transactional scheduler validation; do not use full workspace replacement for a choice click.
6. Extend workspace/client types and the frontend workspace queue.
7. Add preview/confirmation UI.
8. Add modal slot rendering and optimistic candidate selection through the targeted endpoint.
9. Add stale-slot handling for program changes.
10. Run typecheck, backend tests, frontend tests, and production build; then perform the manual acceptance checks.

## Definition of done

The feature is complete when a user can run auto-fill for the current major/minor/certificate combination, see every unambiguous required course added exactly once, see every unresolved choice represented by an editable placeholder, see generated work assigned to valid semesters within the 18-credit cap, choose and schedule candidates, rerun the action safely, and reload the plan without losing courses, terms, notes, or slot state. Required courses must respect prerequisite ordering, and the scheduler should prefer 12–15 credits when feasible. Backend tests must prove that the result is validated, user-owned, transactional, prerequisite-aware, capacity-aware, and consistent with the catalog requirement tree.
