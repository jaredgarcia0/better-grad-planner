import { useEffect, useId, useMemo, useState } from "react";
import type {
  AutoFillProposal,
  PlanRequirementSlot,
  RequirementNode,
} from "../api/client";
import {
  getMajorGeneralEducation,
  getProgramRequirementTree,
} from "../api/client";
import {
  constraintSummary,
  descendantCandidates,
  effectiveCredits,
  findRequirement,
  findRequirementPath,
  requiredCandidatesFor,
  requirementProgress,
  type SlotCandidate,
} from "../requirementSelection";
import type { PlanProgram } from "./PlanLibrary";

type Controls = {
  proposal: AutoFillProposal | null;
  loading: boolean;
  error: string | null;
  applied: boolean;
  appliedCounts: { courses: number; slots: number } | null;
  apply: () => Promise<void>;
  dismiss: () => void;
};

function groupCourseCount(group: RequirementNode): number {
  return descendantCandidates(group).length;
}

function groupSummary(group: RequirementNode): string {
  const count = groupCourseCount(group);
  return `${constraintSummary(group)} · ${count} eligible course${count === 1 ? "" : "s"}`;
}

function statusLabel(slot: Pick<PlanRequirementSlot, "status">) {
  return slot.status === "SELECTED"
    ? "Selected"
    : slot.status === "DISMISSED"
      ? "Handled elsewhere"
      : "Needs a choice";
}

export function AutoFillModal({
  open,
  onClose,
  programs,
  autoFill,
  slots,
  onSelect,
  onClear,
  onDismiss,
  onReopen,
  slotLoadingId,
}: {
  open: boolean;
  onClose: () => void;
  programs: PlanProgram[];
  autoFill: Controls;
  slots: PlanRequirementSlot[];
  onSelect: (
    slot: PlanRequirementSlot,
    candidates: SlotCandidate[],
    selectedRequirementId?: string,
  ) => Promise<void>;
  onClear: (slot: PlanRequirementSlot) => Promise<void>;
  onDismiss: (slot: PlanRequirementSlot) => Promise<void>;
  onReopen: (slot: PlanRequirementSlot) => Promise<void>;
  slotLoadingId: string | null;
}) {
  const titleId = useId();
  const [groups, setGroups] = useState<RequirementNode[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [choice, setChoice] = useState<PlanRequirementSlot | null>(null);
  const [choiceGroupId, setChoiceGroupId] = useState<string | null>(null);
  const [draftCourseIds, setDraftCourseIds] = useState<Set<string>>(new Set());
  const [draftBranchId, setDraftBranchId] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const slotLoading = slotLoadingId !== null;
  const major = programs.find((program) => program.role === "MAJOR");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingGroups(true);
    setGroupError(null);
    Promise.all(
      programs.map(
        async ({ program }) =>
          (await getProgramRequirementTree(program.id)).data,
      ),
    )
      .then(async (trees) => {
        if (major) {
          try {
            const ge = await getMajorGeneralEducation(major.program.id);
            trees.push((await getProgramRequirementTree(ge.data.id)).data);
          } catch {
            // A major without a catalog GE mapping is valid.
          }
        }
        if (!cancelled) setGroups(trees.flat());
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setGroupError(
            error instanceof Error
              ? error.message
              : "Eligible requirements could not be loaded.",
          );
      })
      .finally(() => {
        if (!cancelled) setLoadingGroups(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, programs, major?.program.id]);

  useEffect(() => {
    if (!open) {
      setChoice(null);
      setChoiceGroupId(null);
      setDraftCourseIds(new Set());
      setDraftBranchId(null);
      setMutationError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || slotLoading) return;
      if (choice) {
        setChoice(null);
        setChoiceGroupId(null);
        setDraftCourseIds(new Set());
        setDraftBranchId(null);
      } else {
        autoFill.dismiss();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, choice, slotLoading, autoFill, onClose]);

  const choiceRoot = useMemo(
    () => (choice ? findRequirement(groups, choice.requirementId) : null),
    [choice, groups],
  );
  const choicePath = useMemo(
    () =>
      choiceRoot && choiceGroupId
        ? findRequirementPath(choiceRoot, choiceGroupId)
        : choiceRoot
          ? [choiceRoot]
          : [],
    [choiceRoot, choiceGroupId],
  );
  const activeChoiceGroup = choicePath?.at(-1) ?? null;
  const candidatesById = useMemo(
    () =>
      new Map(
        (choiceRoot ? descendantCandidates(choiceRoot) : []).map(
          (candidate) => [candidate.course.id, candidate],
        ),
      ),
    [choiceRoot],
  );
  const usedCourseIds = useMemo(
    () =>
      new Set(
        slots
          .filter(
            (slot) =>
              slot.requirementId === choice?.requirementId &&
              slot.id !== choice?.id,
          )
          .flatMap((slot) => slot.courseLinks.map((link) => link.courseId)),
      ),
    [slots, choice],
  );
  const draftCandidates = [...draftCourseIds]
    .map((id) => candidatesById.get(id))
    .filter((candidate): candidate is SlotCandidate => Boolean(candidate));
  const draftCredits = draftCandidates.reduce(
    (sum, candidate) => sum + effectiveCredits(candidate),
    0,
  );
  const siblingSelectedCount = usedCourseIds.size;
  const existingProgress = choiceRoot
    ? requirementProgress(
        choiceRoot,
        slots.filter((slot) => slot.id !== choice?.id),
      )
    : null;
  const violatesMaxCourses =
    choiceRoot?.maxCourses != null &&
    siblingSelectedCount + draftCandidates.length > choiceRoot.maxCourses;
  const violatesMaxCredits =
    choiceRoot?.maxCredits != null &&
    (existingProgress?.selectedCredits ?? 0) + draftCredits >
      choiceRoot.maxCredits;

  if (!open) return null;
  const close = () => {
    if (slotLoading) return;
    autoFill.dismiss();
    onClose();
  };
  const leaveChoice = () => {
    setChoice(null);
    setChoiceGroupId(null);
    setDraftCourseIds(new Set());
    setDraftBranchId(null);
  };
  const openChoice = (slot: PlanRequirementSlot) => {
    setMutationError(null);
    setChoiceGroupId(null);
    setDraftCourseIds(new Set());
    setDraftBranchId(null);
    setChoice(slot);
  };
  const toggleBundle = (
    groupId: string,
    candidates: readonly SlotCandidate[],
  ) => {
    setDraftCourseIds((current) => {
      const next = new Set(current);
      const ids = candidates
        .map((candidate) => candidate.course.id)
        .filter((id) => !usedCourseIds.has(id));
      const remove = ids.length > 0 && ids.every((id) => next.has(id));
      ids.forEach((id) => (remove ? next.delete(id) : next.add(id)));
      setDraftBranchId(remove ? null : groupId);
      return next;
    });
  };
  const saveChoice = async () => {
    if (
      !choice ||
      !draftCandidates.length ||
      violatesMaxCourses ||
      violatesMaxCredits
    )
      return;
    setMutationError(null);
    try {
      await onSelect(choice, draftCandidates, draftBranchId ?? undefined);
      leaveChoice();
    } catch (error) {
      setMutationError(
        error instanceof Error
          ? error.message
          : "This requirement choice could not be saved.",
      );
    }
  };
  const runSlotAction = async (action: () => Promise<void>) => {
    setMutationError(null);
    try {
      await action();
    } catch (error) {
      setMutationError(
        error instanceof Error
          ? error.message
          : "This requirement choice could not be updated.",
      );
    }
  };

  const courseCount =
    autoFill.appliedCounts?.courses ??
    autoFill.proposal?.requiredCourses.length ??
    0;
  const slotCount =
    autoFill.appliedCounts?.slots ?? autoFill.proposal?.slots.length ?? 0;
  const staleSlotIds = new Set(
    autoFill.proposal?.staleSlots.map((slot) => slot.id) ?? [],
  );
  const activeSlots = slots.filter((slot) => !staleSlotIds.has(slot.id));
  const slotsByRequirement = new Map<string, PlanRequirementSlot[]>();
  activeSlots.forEach((slot) =>
    slotsByRequirement.set(slot.requirementId, [
      ...(slotsByRequirement.get(slot.requirementId) ?? []),
      slot,
    ]),
  );
  const hasSelectedOption = (slot: PlanRequirementSlot) =>
    slot.status === "SELECTED" && slot.courseLinks.length > 0;
  const requirementChoiceCards = [...slotsByRequirement].sort(
    ([, leftSlots], [, rightSlots]) =>
      Number(leftSlots.every(hasSelectedOption)) -
      Number(rightSlots.every(hasSelectedOption)),
  );

  return (
    <div
      className="placement-overlay auto-fill-modal-overlay"
      role="presentation"
      onMouseDown={close}
    >
      <section
        className="placement-dialog auto-fill-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={slotLoading}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="section-heading">
          <div>
            <p className="eyebrow">Catalog assistant</p>
            <h2 id={titleId}>
              {choice
                ? choice.requirement.name
                : autoFill.applied
                  ? "Resolve requirement choices"
                  : "Auto-fill courses"}
            </h2>
          </div>
          <button
            className="dialog-close"
            type="button"
            aria-label="Close auto-fill"
            disabled={slotLoading}
            onClick={close}
            autoFocus
          >
            ×
          </button>
        </div>
        <fieldset
          className="slot-mutation-fieldset"
          disabled={slotLoading}
          aria-busy={slotLoading}
        >
          {choice ? (
            <>
              {loadingGroups ? (
                <p className="muted">Loading eligible requirements…</p>
              ) : groupError ? (
                <p className="error-message" role="alert">
                  {groupError}
                </p>
              ) : activeChoiceGroup ? (
                <>
                  <p className="requirement-rule">
                    <strong>{constraintSummary(choiceRoot!)}</strong>
                  </p>
                  {choiceRoot &&
                    (() => {
                      const progress = requirementProgress(choiceRoot, slots);
                      return (
                        <p className="muted">
                          Currently selected: {progress.selectedCourses} of{" "}
                          {progress.requiredCourses} required course
                          {progress.requiredCourses === 1 ? "" : "s"}
                          {choiceRoot.minCredits != null
                            ? ` · ${progress.selectedCredits} of ${choiceRoot.minCredits} credits`
                            : ""}
                          .
                        </p>
                      );
                    })()}
                  {choicePath && choicePath.length > 1 && (
                    <nav
                      className="requirement-choice-breadcrumb"
                      aria-label="Requirement category path"
                    >
                      {choicePath.map((group, index) => (
                        <span key={group.id}>
                          {index > 0 && " / "}
                          <button
                            type="button"
                            className="text-button"
                            onClick={() =>
                              setChoiceGroupId(index ? group.id : null)
                            }
                          >
                            {group.name}
                          </button>
                        </span>
                      ))}
                    </nav>
                  )}
                  {activeChoiceGroup.description && (
                    <p className="muted">{activeChoiceGroup.description}</p>
                  )}
                  <div
                    className="requirement-choice-list"
                    role="list"
                    aria-label={`Options for ${activeChoiceGroup.name}`}
                  >
                    {activeChoiceGroup.children.map((group) => {
                      const required =
                        group.operator === "ALL"
                          ? requiredCandidatesFor(group)
                          : [];
                      const selected =
                        required.length > 0 &&
                        required.every((candidate) =>
                          draftCourseIds.has(candidate.course.id),
                        );
                      const unavailable = required.some((candidate) =>
                        usedCourseIds.has(candidate.course.id),
                      );
                      return (
                        <button
                          className={`requirement-category-choice${selected ? " is-selected" : ""}`}
                          type="button"
                          role="listitem"
                          key={group.id}
                          disabled={
                            group.operator === "ALL" &&
                            (!required.length || unavailable)
                          }
                          aria-pressed={
                            group.operator === "ALL" ? selected : undefined
                          }
                          onClick={() =>
                            group.operator === "ALL"
                              ? toggleBundle(group.id, required)
                              : setChoiceGroupId(group.id)
                          }
                        >
                          <span>
                            <strong>{group.name}</strong>
                            <small>
                              {group.operator === "ANY"
                                ? "Open this choice category"
                                : selected
                                  ? "Required bundle selected"
                                  : "Select this required bundle"}
                            </small>
                          </span>
                          <small>{groupSummary(group)}</small>
                        </button>
                      );
                    })}
                    {activeChoiceGroup.courses.map((candidate) => {
                      const selected = draftCourseIds.has(candidate.course.id);
                      const used = usedCourseIds.has(candidate.course.id);
                      return (
                        <button
                          type="button"
                          role="listitem"
                          key={candidate.course.id}
                          disabled={used}
                          className={selected ? "is-selected" : ""}
                          aria-pressed={selected}
                          onClick={() => {
                            setDraftBranchId(null);
                            setDraftCourseIds(
                              selected
                                ? new Set()
                                : new Set([candidate.course.id]),
                            );
                          }}
                        >
                          <span>
                            <strong>{candidate.course.code}</strong> ·{" "}
                            {candidate.course.title}
                          </span>
                          <small>
                            {effectiveCredits(candidate)} cr
                            {candidate.minGrade
                              ? ` · ${candidate.minGrade} or higher`
                              : ""}
                            {used
                              ? " · already counts"
                              : selected
                                ? " · selected"
                                : ""}
                          </small>
                        </button>
                      );
                    })}
                    {!activeChoiceGroup.children.length &&
                      !activeChoiceGroup.courses.length && (
                        <p className="muted">
                          No eligible courses are available for this category.
                        </p>
                      )}
                  </div>
                  {draftCandidates.length > 0 && (
                    <div
                      className="requirement-selection-summary"
                      aria-live="polite"
                    >
                      <strong>
                        {draftCandidates.length} course
                        {draftCandidates.length === 1 ? "" : "s"} selected ·{" "}
                        {draftCredits} credits
                      </strong>
                      <span>
                        {draftCandidates
                          .map((candidate) => candidate.course.code)
                          .join(", ")}
                      </span>
                    </div>
                  )}
                  {(violatesMaxCourses || violatesMaxCredits) && (
                    <p className="error-message" role="alert">
                      This selection exceeds the requirement’s maximum. Remove a
                      course before saving.
                    </p>
                  )}
                  {mutationError && (
                    <p className="error-message" role="alert">
                      {mutationError}
                    </p>
                  )}
                </>
              ) : (
                <p className="muted">
                  This requirement is no longer available in the catalog.
                </p>
              )}
              <div className="placement-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => {
                    if (choicePath && choicePath.length > 1)
                      setChoiceGroupId(choicePath[choicePath.length - 2]!.id);
                    else leaveChoice();
                  }}
                >
                  {choicePath && choicePath.length > 1
                    ? "Back to category"
                    : "Back"}
                </button>
                <button
                  className="primary-button"
                  type="button"
                  disabled={
                    !draftCandidates.length ||
                    violatesMaxCourses ||
                    violatesMaxCredits ||
                    loadingGroups
                  }
                  onClick={() => {
                    void saveChoice();
                  }}
                >
                  Use selected course{draftCandidates.length === 1 ? "" : "s"}
                </button>
              </div>
            </>
          ) : (
            <>
              {autoFill.loading && (
                <p className="muted">Preparing your catalog plan…</p>
              )}
              {autoFill.error && (
                <p className="error-message" role="alert">
                  {autoFill.error}
                </p>
              )}
              {mutationError && (
                <p className="error-message" role="alert">
                  {mutationError}
                </p>
              )}
              {autoFill.proposal && (
                <>
                  <p>
                    {courseCount} required course{courseCount === 1 ? "" : "s"}{" "}
                    {autoFill.applied ? "added" : "will be added"} and{" "}
                    {slotCount} choice slot{slotCount === 1 ? "" : "s"}{" "}
                    {autoFill.applied ? "created" : "will be created"}.
                  </p>
                  {autoFill.proposal.requiredCourses.length > 0 && (
                    <details>
                      <summary>
                        Required courses (
                        {autoFill.proposal.requiredCourses.length})
                      </summary>
                      <ul>
                        {autoFill.proposal.requiredCourses.map(({ course }) => (
                          <li key={course.id}>
                            {course.code} — {course.title}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {autoFill.proposal.slots.length > 0 && (
                    <details>
                      <summary>
                        Requirements needing choices (
                        {autoFill.proposal.slots.length})
                      </summary>
                      <ul>
                        {autoFill.proposal.slots.map((slot) => (
                          <li key={`${slot.requirementId}:${slot.sequence}`}>
                            {slot.requirementName}: choose {slot.requiredCount}
                            {slot.minCredits != null
                              ? ` and complete at least ${slot.minCredits} credits`
                              : ""}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {autoFill.proposal.existingCourseIds.length > 0 && (
                    <p className="muted">
                      Already covered by planned courses:{" "}
                      {autoFill.proposal.existingCourseIds.length}.
                    </p>
                  )}
                  {autoFill.proposal.unresolved.length > 0 && (
                    <details open>
                      <summary>
                        Warnings ({autoFill.proposal.unresolved.length})
                      </summary>
                      <ul>
                        {autoFill.proposal.unresolved.map((issue, index) => (
                          <li key={`${issue.code}-${index}`}>
                            {issue.message}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {autoFill.proposal.staleSlots.length > 0 && (
                    <section className="stale-slot-review" role="alert">
                      <strong>Review retained choices</strong>
                      <p>
                        {autoFill.proposal.staleSlots.length} choice slot
                        {autoFill.proposal.staleSlots.length === 1
                          ? " is"
                          : "s are"}{" "}
                        from a program that is no longer selected. They have
                        been kept, but cannot count toward the current plan.
                      </p>
                      <ul>
                        {autoFill.proposal.staleSlots.map((slot) => (
                          <li key={slot.id}>
                            {slot.requirementName} ({statusLabel(slot)})
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </>
              )}
              {slotsByRequirement.size > 0 && (
                <section className="auto-fill-modal__slots">
                  <h3>Requirement choices</h3>
                  {requirementChoiceCards.map(
                    ([requirementId, requirementSlots]) => {
                      const requirement = findRequirement(
                        groups,
                        requirementId,
                      );
                      const progress = requirement
                        ? requirementProgress(requirement, slots)
                        : null;
                      return (
                        <article
                          className="requirement-slot-group"
                          key={requirementId}
                        >
                          <div className="requirement-slot__summary">
                            <div>
                              <strong>
                                {requirementSlots[0]!.requirement.name}
                              </strong>
                              {requirement && (
                                <span>{constraintSummary(requirement)}</span>
                              )}
                            </div>
                            <span>
                              {progress?.complete
                                ? "Complete"
                                : `${progress?.selectedCourses ?? 0} selected`}
                            </span>
                          </div>
                          {progress && (
                            <p className="muted">
                              {progress.selectedCourses} of{" "}
                              {progress.requiredCourses} distinct courses
                              {requirement?.minCredits != null
                                ? ` · ${progress.selectedCredits} of ${requirement.minCredits} credits`
                                : ""}
                              {progress.dismissedSlots
                                ? ` · ${progress.dismissedSlots} handled elsewhere`
                                : ""}
                            </p>
                          )}
                          {[...requirementSlots]
                            .sort(
                              (left, right) =>
                                Number(hasSelectedOption(left)) -
                                Number(hasSelectedOption(right)),
                            )
                            .map((slot) => (
                              <div
                                className={`requirement-slot requirement-slot--${slot.status.toLowerCase()}`}
                                key={slot.id}
                              >
                                <div className="requirement-slot__summary">
                                  <strong>Choice {slot.sequence + 1}</strong>
                                  <span>{statusLabel(slot)}</span>
                                </div>
                                {slot.status === "SELECTED" ? (
                                  <div className="requirement-slot__selected">
                                    <span>
                                      {slot.courseLinks
                                        .map((link) => link.course.code)
                                        .join(", ")}
                                    </span>
                                    <button
                                      className="text-button"
                                      type="button"
                                      disabled={slotLoadingId === slot.id}
                                      onClick={() => {
                                        void runSlotAction(() => onClear(slot));
                                      }}
                                    >
                                      Clear
                                    </button>
                                  </div>
                                ) : slot.status === "DISMISSED" ? (
                                  <div className="requirement-slot__selected">
                                    <span>Not verified as complete.</span>
                                    <button
                                      className="text-button"
                                      type="button"
                                      disabled={slotLoadingId === slot.id}
                                      onClick={() => {
                                        void runSlotAction(() =>
                                          onReopen(slot),
                                        );
                                      }}
                                    >
                                      Reopen
                                    </button>
                                  </div>
                                ) : (
                                  <div className="requirement-slot__selected">
                                    <button
                                      className="secondary-button"
                                      type="button"
                                      disabled={
                                        loadingGroups || Boolean(groupError) || slotLoadingId === slot.id
                                      }
                                      onClick={() => openChoice(slot)}
                                    >
                                      Choose option
                                    </button>
                                    <button
                                      className="text-button"
                                      type="button"
                                      disabled={slotLoadingId === slot.id}
                                      onClick={() => {
                                        void runSlotAction(() =>
                                          onDismiss(slot),
                                        );
                                      }}
                                    >
                                      Mark handled elsewhere
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))}
                        </article>
                      );
                    },
                  )}
                </section>
              )}
              <div className="placement-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={close}
                >
                  Close
                </button>
                {autoFill.proposal && !autoFill.applied && (
                  <button
                    className="primary-button"
                    type="button"
                    disabled={autoFill.loading}
                    onClick={() => {
                      void autoFill.apply();
                    }}
                  >
                    {autoFill.loading ? "Adding…" : "Add to plan"}
                  </button>
                )}
              </div>
            </>
          )}
        </fieldset>
        {false && slotLoading && (
          <div
            className="slot-mutation-overlay"
            role="status"
            aria-live="assertive"
          >
            <span className="slot-spinner" aria-hidden="true" />
            <strong>Saving your course choice…</strong>
            <span>Please wait while the plan updates.</span>
          </div>
        )}
      </section>
    </div>
  );
}
