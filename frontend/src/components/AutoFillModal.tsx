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

function candidatesFor(group: RequirementNode | null): SlotCandidate[] {
  if (!group) return [];
  const all = [...group.courses, ...group.children.flatMap(candidatesFor)];
  return [...new Map(all.map((candidate) => [candidate.course.id, candidate])).values()];
}

export function AutoFillModal({ open, onClose, programs, autoFill, slots, onSelect, onClear, onDismiss, onReopen }: {
  open: boolean;
  onClose: () => void;
  programs: PlanProgram[];
  autoFill: Controls;
  slots: PlanRequirementSlot[];
  onSelect: (slot: PlanRequirementSlot, candidate: SlotCandidate) => void;
  onClear: (slot: PlanRequirementSlot) => void;
  onDismiss: (slot: PlanRequirementSlot) => void;
  onReopen: (slot: PlanRequirementSlot) => void;
}) {
  const titleId = useId();
  const [groups, setGroups] = useState<RequirementNode[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [choice, setChoice] = useState<PlanRequirementSlot | null>(null);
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
    if (!open) setChoice(null);
  }, [open]);

  const candidates = useMemo(() => candidatesFor(choice ? findRequirement(groups, choice.requirementId) : null), [choice, groups]);
  if (!open) return null;
  const close = () => { autoFill.dismiss(); onClose(); };
  const courseCount = autoFill.appliedCounts?.courses ?? autoFill.proposal?.requiredCourses.length ?? 0;
  const slotCount = autoFill.appliedCounts?.slots ?? autoFill.proposal?.slots.length ?? 0;

  return <div className="placement-overlay auto-fill-modal-overlay" role="presentation" onMouseDown={close}>
    <section className="placement-dialog auto-fill-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}
      onMouseDown={(event) => event.stopPropagation()}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Catalog assistant</p>
          <h2 id={titleId}>{choice ? choice.requirement.name : autoFill.applied ? "Courses added to your plan" : "Auto-fill courses"}</h2>
        </div>
        <button className="dialog-close" type="button" aria-label="Close auto-fill" onClick={close}>×</button>
      </div>
      {choice ? <>
        <p className="muted">Choose a course for this requirement{choice.termKey ? `; it will be placed in ${choice.termKey.replace("-", " ")}` : ""}.</p>
        <div className="requirement-choice-list" role="list">
          {loadingGroups ? <p className="muted">Loading eligible courses…</p> : candidates.map((candidate) => <button type="button" role="listitem" key={candidate.course.id}
            onClick={() => { onSelect(choice, candidate); setChoice(null); }}>
            <span><strong>{candidate.course.code}</strong> · {candidate.course.title}</span>
            <small>{candidate.creditsOverride ?? candidate.course.credits} credits</small>
          </button>)}
          {!loadingGroups && !candidates.length && <p className="muted">No eligible courses are available for this requirement.</p>}
        </div>
        <div className="placement-actions"><button className="secondary-button" type="button" onClick={() => setChoice(null)}>Back</button></div>
      </> : <>
        {autoFill.loading && <p className="muted">Preparing your catalog plan…</p>}
        {autoFill.error && <p className="error-message" role="alert">{autoFill.error}</p>}
        {autoFill.proposal && <>
          <p>{courseCount} required course{courseCount === 1 ? "" : "s"} {autoFill.applied ? "added" : "will be added"} and {slotCount} choice slot{slotCount === 1 ? "" : "s"} {autoFill.applied ? "created" : "will be created"}.</p>
          {autoFill.proposal.requiredCourses.length > 0 && <details><summary>Will add ({autoFill.proposal.requiredCourses.length})</summary><ul>{autoFill.proposal.requiredCourses.map(({ course }) => <li key={course.id}>{course.code} — {course.title}</li>)}</ul></details>}
          {autoFill.proposal.unresolved.length > 0 && <details open><summary>Warnings ({autoFill.proposal.unresolved.length})</summary><ul>{autoFill.proposal.unresolved.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}</ul></details>}
        </>}
        {slots.length > 0 && <section className="auto-fill-modal__slots"><h3>Your requirement choices</h3>{slots.map((slot) => <article className="requirement-slot" key={slot.id}>
          <div className="requirement-slot__summary"><strong>{slot.requirement.name}</strong><span>{slot.status === "OPEN" ? "Needs a choice" : slot.status === "SELECTED" ? "Selected" : "Dismissed"}</span></div>
          {slot.status === "SELECTED" ? <div className="requirement-slot__selected"><span>{slot.selectedCourse?.code ?? "Selected course"}</span><button className="text-button" type="button" onClick={() => onClear(slot)}>Clear choice</button></div>
            : slot.status === "DISMISSED" ? <div className="requirement-slot__selected"><span>Handled elsewhere</span><button className="text-button" type="button" onClick={() => onReopen(slot)}>Reopen</button></div>
              : <div className="requirement-slot__selected"><button className="secondary-button" type="button" onClick={() => setChoice(slot)}>Choose course</button><button className="text-button" type="button" onClick={() => onDismiss(slot)}>Mark handled elsewhere</button></div>}
        </article>)}</section>}
        <div className="placement-actions"><button className="secondary-button" type="button" onClick={close}>Close</button>{autoFill.proposal && !autoFill.applied && <button className="primary-button" type="button" disabled={autoFill.loading} onClick={() => { void autoFill.apply(); }}>{autoFill.loading ? "Adding…" : "Add to plan"}</button>}</div>
      </>}
    </section>
  </div>;
}
