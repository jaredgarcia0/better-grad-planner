import { useEffect, useId, useMemo, useState } from "react";
import type { AutoFillProposal, PlanRequirementSlot, RequirementCourseLink, RequirementNode } from "../api/client";
import { getMajorGeneralEducation, getProgramRequirementTree } from "../api/client";
import type { PlanProgram } from "./PlanLibrary";

type SlotCandidate = Pick<RequirementCourseLink, "course" | "creditsOverride" | "minGrade">;
type Controls = {
  proposal: AutoFillProposal | null;
  loading: boolean;
  error: string | null;
  applied: boolean;
  appliedCounts: { courses: number; slots: number } | null;
  apply: () => Promise<void>;
  dismiss: () => void;
};

function findRequirement(groups: readonly RequirementNode[], id: string): RequirementNode | null {
  for (const group of groups) {
    if (group.id === id) return group;
    const child = findRequirement(group.children, id);
    if (child) return child;
  }
  return null;
}

function findRequirementPath(group: RequirementNode, id: string): RequirementNode[] | null {
  if (group.id === id) return [group];
  for (const child of group.children) {
    const path = findRequirementPath(child, id);
    if (path) return [group, ...path];
  }
  return null;
}

function groupCourseCount(group: RequirementNode): number {
  return group.courses.length + group.children.reduce((count, child) => count + groupCourseCount(child), 0);
}

function groupSummary(group: RequirementNode): string {
  const requirements: string[] = [];
  if (group.minCourses) requirements.push(`${group.minCourses} course${group.minCourses === 1 ? "" : "s"} required`);
  if (group.minCredits) requirements.push(`${group.minCredits} credits required`);
  return requirements.join(" · ") || `${groupCourseCount(group)} eligible course${groupCourseCount(group) === 1 ? "" : "s"}`;
}

/** An ALL group commits each of its direct courses and any nested ALL branch. */
function requiredCandidatesFor(group: RequirementNode): SlotCandidate[] {
  const candidates = [
    ...group.courses,
    ...group.children
      .filter((child) => child.operator === "ALL")
      .flatMap(requiredCandidatesFor),
  ];
  return [...new Map(candidates.map((candidate) => [candidate.course.id, candidate])).values()];
}

export function AutoFillModal({ open, onClose, programs, autoFill, slots, onSelect, onDismiss, slotLoading }: {
  open: boolean;
  onClose: () => void;
  programs: PlanProgram[];
  autoFill: Controls;
  slots: PlanRequirementSlot[];
  onSelect: (slot: PlanRequirementSlot, candidate: SlotCandidate) => Promise<void>;
  onDismiss: (slot: PlanRequirementSlot) => Promise<void>;
  slotLoading: boolean;
}) {
  const titleId = useId();
  const [groups, setGroups] = useState<RequirementNode[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [choice, setChoice] = useState<PlanRequirementSlot | null>(null);
  const [choiceGroupId, setChoiceGroupId] = useState<string | null>(null);
  const major = programs.find((program) => program.role === "MAJOR");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingGroups(true);
    Promise.all(programs.map(async ({ program }) => (await getProgramRequirementTree(program.id)).data))
      .then(async (trees) => {
        if (major) {
          try {
            const ge = await getMajorGeneralEducation(major.program.id);
            trees.push((await getProgramRequirementTree(ge.data.id)).data);
          } catch { /* A major without a GE mapping is valid. */ }
        }
        if (!cancelled) setGroups(trees.flat());
      })
      .finally(() => { if (!cancelled) setLoadingGroups(false); });
    return () => { cancelled = true; };
  }, [open, programs, major?.program.id]);

  useEffect(() => {
    if (!open) {
      setChoice(null);
      setChoiceGroupId(null);
    }
  }, [open]);

  const choiceRoot = useMemo(
    () => choice ? findRequirement(groups, choice.requirementId) : null,
    [choice, groups],
  );
  const choicePath = useMemo(
    () => choiceRoot && choiceGroupId ? findRequirementPath(choiceRoot, choiceGroupId) : choiceRoot ? [choiceRoot] : [],
    [choiceRoot, choiceGroupId],
  );
  const activeChoiceGroup = choicePath?.at(-1) ?? null;
  const hasNestedChoiceGroups = Boolean(choiceRoot?.children.length);
  if (!open) return null;
  const close = () => {
    if (slotLoading) return;
    autoFill.dismiss();
    onClose();
  };
  const courseCount = autoFill.appliedCounts?.courses ?? autoFill.proposal?.requiredCourses.length ?? 0;
  const slotCount = autoFill.appliedCounts?.slots ?? autoFill.proposal?.slots.length ?? 0;
  const openSlots = slots.filter((slot) => slot.status === "OPEN");
  const selectCandidates = async (slot: PlanRequirementSlot, candidates: readonly SlotCandidate[]) => {
    try {
      // An ALL category is one student choice, but every required course in it
      // must be added. Save sequentially so each course is scheduled against
      // the courses the preceding mutation has already placed.
      for (const candidate of candidates) await onSelect(slot, candidate);
      setChoice(null);
      setChoiceGroupId(null);
    } catch {
      // The workspace error banner retains the failure detail and the chooser
      // stays open so the student can retry or choose a different course.
    }
  };

  return <div className="placement-overlay auto-fill-modal-overlay" role="presentation" onMouseDown={close}>
    <section className="placement-dialog auto-fill-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={slotLoading}
      onMouseDown={(event) => event.stopPropagation()}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Catalog assistant</p>
          <h2 id={titleId}>{choice ? choice.requirement.name : autoFill.applied ? "Courses added to your plan" : "Auto-fill courses"}</h2>
        </div>
        <button className="dialog-close" type="button" aria-label="Close auto-fill" disabled={slotLoading} onClick={close}>×</button>
      </div>
      <fieldset className="slot-mutation-fieldset" disabled={slotLoading} aria-busy={slotLoading}>
      {choice ? <>
        <p className="muted">{hasNestedChoiceGroups ? "Choose a category, then a course" : "Choose a course"} for this requirement{choice.termKey ? `; it will be placed in ${choice.termKey.replace("-", " ")}` : ""}.</p>
        {!loadingGroups && choicePath && choicePath.length > 1 && <nav className="requirement-choice-breadcrumb" aria-label="Requirement category path">
          {choicePath.map((group, index) => <span key={group.id}>{index > 0 && " / "}<button type="button" className="text-button" onClick={() => setChoiceGroupId(index ? group.id : null)}>{group.name}</button></span>)}
        </nav>}
        <div className="requirement-choice-list" role="list">
          {loadingGroups ? <p className="muted">Loading eligible courses…</p> : activeChoiceGroup ? <>
            {activeChoiceGroup.description && <p className="muted">{activeChoiceGroup.description}</p>}
            {activeChoiceGroup.children.map((group) => <button className="requirement-category-choice" type="button" role="listitem" key={group.id}
              onClick={() => {
                const required = requiredCandidatesFor(group);
                if (group.operator === "ALL" && required.length) void selectCandidates(choice, required);
                else setChoiceGroupId(group.id);
              }}>
              <span><strong>{group.name}</strong><small>{group.operator === "ANY" ? "Choose from this category" : "Add all required courses"}</small></span>
              <small>{groupSummary(group)}</small>
            </button>)}
            {activeChoiceGroup.courses.map((candidate) => <button type="button" role="listitem" key={candidate.course.id}
              onClick={() => { void selectCandidates(choice, [candidate]); }}>
              <span><strong>{candidate.course.code}</strong> · {candidate.course.title}</span>
              <small>{candidate.creditsOverride ?? candidate.course.credits} credits</small>
            </button>)}
            {!activeChoiceGroup.children.length && !activeChoiceGroup.courses.length && <p className="muted">No eligible courses are available for this category.</p>}
          </> : <p className="muted">This requirement is no longer available in the catalog.</p>}
        </div>
        <div className="placement-actions"><button className="secondary-button" type="button" onClick={() => {
          if (choicePath && choicePath.length > 1) setChoiceGroupId(choicePath[choicePath.length - 2]!.id);
          else { setChoice(null); setChoiceGroupId(null); }
        }}>{choicePath && choicePath.length > 1 ? "Back to category" : "Back"}</button></div>
      </> : <>
        {autoFill.loading && <p className="muted">Preparing your catalog plan…</p>}
        {autoFill.error && <p className="error-message" role="alert">{autoFill.error}</p>}
        {autoFill.proposal && (courseCount > 0 || slotCount > 0) && <>
          <p>{courseCount} required course{courseCount === 1 ? "" : "s"} {autoFill.applied ? "added" : "will be added"} and {slotCount} choice slot{slotCount === 1 ? "" : "s"} {autoFill.applied ? "created" : "will be created"}.</p>
          {autoFill.proposal.requiredCourses.length > 0 && <details><summary>Will add ({autoFill.proposal.requiredCourses.length})</summary><ul>{autoFill.proposal.requiredCourses.map(({ course }) => <li key={course.id}>{course.code} — {course.title}</li>)}</ul></details>}
          {autoFill.proposal.unresolved.length > 0 && <details open><summary>Warnings ({autoFill.proposal.unresolved.length})</summary><ul>{autoFill.proposal.unresolved.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}</ul></details>}
        </>}
        {openSlots.length > 0 && <section className="auto-fill-modal__slots"><h3>Choices needing your attention</h3>{openSlots.map((slot) => <article className="requirement-slot" key={slot.id}>
          <div className="requirement-slot__summary"><strong>{slot.requirement.name}</strong><span>{slot.status === "OPEN" ? "Needs a choice" : slot.status === "SELECTED" ? "Selected" : "Dismissed"}</span></div>
          <div className="requirement-slot__selected"><button className="secondary-button" type="button" onClick={() => { setChoiceGroupId(null); setChoice(slot); }}>{slot.requirement.name ? "Choose option" : "Choose course"}</button><button className="text-button" type="button" onClick={() => { void onDismiss(slot).catch(() => undefined); }}>Mark handled elsewhere</button></div>
        </article>)}</section>}
        <div className="placement-actions"><button className="secondary-button" type="button" onClick={close}>Close</button>{autoFill.proposal && !autoFill.applied && <button className="primary-button" type="button" disabled={autoFill.loading} onClick={() => { void autoFill.apply(); }}>{autoFill.loading ? "Adding…" : "Add to plan"}</button>}</div>
      </>}
      </fieldset>
      {slotLoading && <div className="slot-mutation-overlay" role="status" aria-live="assertive">
        <span className="slot-spinner" aria-hidden="true" />
        <strong>Saving your course choice…</strong>
        <span>Please wait while the plan updates.</span>
      </div>}
    </section>
  </div>;
}
