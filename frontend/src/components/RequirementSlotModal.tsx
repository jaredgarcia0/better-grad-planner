import { useEffect, useId } from "react";
import type { PlanRequirementSlot } from "../api/client";
import type { SlotCandidate } from "./RequirementsPanel";

type RequirementSlotModalProps = {
  slot: PlanRequirementSlot;
  candidates: SlotCandidate[];
  onSelect: (candidate: SlotCandidate) => void;
  onClose: () => void;
};

/** Keeps a potentially long list of elective choices out of the requirements dashboard. */
export function RequirementSlotModal({ slot, candidates, onSelect, onClose }: RequirementSlotModalProps) {
  const titleId = useId();

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="placement-overlay placement-overlay--requirement-choice" role="presentation" onMouseDown={onClose}>
      <section className="placement-dialog requirement-choice-dialog" role="dialog" aria-modal="true"
        aria-labelledby={titleId} onMouseDown={(event) => event.stopPropagation()}>
        <div className="section-heading">
          <div>
            <p className="eyebrow">Requirement choice</p>
            <h2 id={titleId}>{slot.requirement.name}</h2>
          </div>
          <button className="dialog-close" type="button" aria-label="Close course choices" onClick={onClose}>×</button>
        </div>
        <p className="muted">Choose a course to add to your plan{slot.termKey ? ` for ${slot.termKey.replace("-", " ")}` : ""}.</p>
        <div className="requirement-choice-list" role="list" aria-label={`Eligible courses for ${slot.requirement.name}`}>
          {candidates.map((candidate) => (
            <button key={candidate.course.id} type="button" role="listitem" onClick={() => onSelect(candidate)}>
              <span><strong>{candidate.course.code}</strong> · {candidate.course.title}</span>
              <small>{candidate.creditsOverride ?? candidate.course.credits} cr{candidate.minGrade ? ` · ${candidate.minGrade} or higher` : ""}</small>
            </button>
          ))}
        </div>
        <div className="placement-actions">
          <button className="secondary-button" type="button" onClick={onClose}>Cancel</button>
        </div>
      </section>
    </div>
  );
}
