import { useEffect, useId, useMemo, useState, type DragEvent } from "react";
import {
  Course,
  AutoFillProposal,
  getMajorGeneralEducation,
  getProgramRequirementTree,
  Program,
  PlanRequirementSlot,
  RequirementNode,
} from "../api/client";
import { getCourseStatusLabel, type CourseStatus } from "../courseStatus";
import {
  courseStatusProgress,
  overallCourseStatusProgress,
  type CourseStatusProgress,
} from "../requirementSelection";
import { CourseDetailsModal } from "./CourseDetailsModal";
import type { PlannedCourse } from "./PlanBoard";
import { PlanProgram } from "./PlanLibrary";

type RequirementTab = {
  id: string;
  program: Program;
  label: string;
};
type AutoFillControls = {
  proposal: AutoFillProposal | null;
  loading: boolean;
  error: string | null;
  applied: boolean;
  preview: () => Promise<void>;
  apply: () => Promise<void>;
  dismiss: () => void;
};
type ProgramRequirements = { tab: RequirementTab; groups: RequirementNode[] };
type CourseSelection = {
  course: Course;
  creditsOverride?: number | null;
  minGrade?: string | null;
};

const statusDotClasses: Record<CourseStatus, string> = {
  PLANNED: "planned",
  IN_PROGRESS: "in-progress",
  COMPLETED: "complete",
};

function roleLabel(role: PlanProgram["role"]) {
  return role[0] + role.slice(1).toLowerCase();
}
function groupConstraints(group: RequirementNode) {
  const constraints: string[] = [];
  if (group.minCourses)
    constraints.push(
      `${group.minCourses} course${group.minCourses === 1 ? "" : "s"} required`,
    );
  if (group.minCredits)
    constraints.push(`${group.minCredits} credits required`);
  if (group.maxCourses) constraints.push(`up to ${group.maxCourses} courses`);
  if (group.maxCredits) constraints.push(`up to ${group.maxCredits} credits`);
  return constraints.join(" · ");
}

function groupCourseCount(group: RequirementNode): number {
  return (
    group.courses.length +
    group.children.reduce((total, child) => total + groupCourseCount(child), 0)
  );
}

function startCourseDrag(event: DragEvent<HTMLElement>, course: Course) {
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData("application/bgp-course", JSON.stringify(course));
}

function RequirementProgressBar({
  progress,
  size = "default",
}: {
  progress: CourseStatusProgress;
  size?: "default" | "compact";
}) {
  const { target, completed, planned, remaining } = progress;
  const denominator = Math.max(target, 1);
  const label = `${completed} completed, ${planned} planned, ${remaining} still to plan, of ${target} required`;
  return (
    <div
      className={`requirement-progress-bar requirement-progress-bar--${size}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={target}
      aria-valuenow={completed + planned}
      aria-label={label}
      title={label}
    >
      {completed > 0 && (
        <span
          className="requirement-progress-bar__segment requirement-progress-bar__segment--completed"
          style={{ width: `${(completed / denominator) * 100}%` }}
        />
      )}
      {planned > 0 && (
        <span
          className="requirement-progress-bar__segment requirement-progress-bar__segment--planned"
          style={{ width: `${(planned / denominator) * 100}%` }}
        />
      )}
    </div>
  );
}

function RequirementGroupView({
  group,
  statusByCourseId,
  expandedGroupIds,
  onToggle,
  onSelectCourse,
  level = 0,
}: {
  group: RequirementNode;
  statusByCourseId: Map<string, CourseStatus>;
  expandedGroupIds: Set<string>;
  onToggle: (id: string) => void;
  onSelectCourse: (
    course: Course,
    creditsOverride?: number | null,
    minGrade?: string | null,
  ) => void;
  level?: number;
}) {
  const isExpanded = expandedGroupIds.has(group.id);
  const contentId = useId();
  const courseCount = groupCourseCount(group);
  const constraints = groupConstraints(group);
  const progress = useMemo(
    () => courseStatusProgress(group, statusByCourseId),
    [group, statusByCourseId],
  );

  return (
    <section className={`requirement-group requirement-group--level-${level}`}>
      <button
        className="requirement-group-toggle"
        type="button"
        onClick={() => onToggle(group.id)}
        aria-expanded={isExpanded}
        aria-controls={contentId}
      >
        <span className="requirement-group-toggle__icon" aria-hidden="true">
          {isExpanded ? "−" : "+"}
        </span>
        <span className="requirement-group-toggle__copy">
          <strong>{group.name}</strong>
          <span>
            {group.requirementType.replaceAll("_", " ")} ·{" "}
            {group.operator === "ANY" ? "Choose any" : "Complete all"}
          </span>
        </span>
        <span className="requirement-group-toggle__summary">
          {progress.target > 0 ? (
            <>
              <RequirementProgressBar progress={progress} size="compact" />
              <em>
                {progress.completed + progress.planned} of {progress.target} planned
              </em>
            </>
          ) : (
            constraints || `${courseCount} course${courseCount === 1 ? "" : "s"}`
          )}
        </span>
      </button>
      {isExpanded && (
        <div className="requirement-group-content" id={contentId}>
          {group.description && (
            <p className="requirement-group-description">{group.description}</p>
          )}
          {group.courses.map(({ id, course, creditsOverride, minGrade }) => {
            const status = statusByCourseId.get(course.id);
            const statusLabel = status
              ? getCourseStatusLabel(status)
              : "Not yet planned";
            return (
              <div
                className="requirement-item"
                key={id}
                draggable
                role="button"
                tabIndex={0}
                aria-label={`View details for ${course.code} (${statusLabel})`}
                onClick={() => onSelectCourse(course, creditsOverride, minGrade)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectCourse(course, creditsOverride, minGrade);
                  }
                }}
                onDragStart={(event) => startCourseDrag(event, course)}
              >
                <span
                  className={`status-dot ${status ? statusDotClasses[status] : "open"}`}
                  title={statusLabel}
                  aria-hidden="true"
                />
                <div>
                  <strong>{course.code}</strong>
                  <span>{course.title}</span>
                  {minGrade && <small>Minimum grade: {minGrade}</small>}
                </div>
                <b>{creditsOverride ?? course.credits} cr</b>
              </div>
            );
          })}
          {group.children.map((child) => (
            <RequirementGroupView
              key={child.id}
              group={child}
              statusByCourseId={statusByCourseId}
              expandedGroupIds={expandedGroupIds}
              onToggle={onToggle}
              onSelectCourse={onSelectCourse}
              level={level + 1}
            />
          ))}
          {!group.courses.length && !group.children.length && (
            <p className="requirement-empty muted">
              No course requirements have been listed for this section.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

async function loadProgramRequirements(
  program: PlanProgram,
): Promise<ProgramRequirements> {
  const result = await getProgramRequirementTree(program.program.id);
  return {
    tab: {
      id: `program-${program.program.id}`,
      program: program.program,
      label: roleLabel(program.role),
    },
    groups: result.data,
  };
}

async function loadGeneralEducationRequirements(
  major: PlanProgram,
): Promise<ProgramRequirements> {
  const generalEducation = await getMajorGeneralEducation(major.program.id);
  const result = await getProgramRequirementTree(generalEducation.data.id);
  return {
    tab: {
      id: `general-education-${generalEducation.data.id}`,
      program: generalEducation.data,
      label: "General education",
    },
    groups: result.data,
  };
}

export function RequirementsPanel({
  programs,
  plannedCourses,
  onPlanCourse,
  canAutoFill,
  autoFill,
  autoFillLoading,
  onOpenAutoFill,
  requirementSlots,
}: {
  programs: PlanProgram[];
  plannedCourses: PlannedCourse[];
  onPlanCourse: (course: Course) => void;
  canAutoFill: boolean;
  autoFill: AutoFillControls;
  autoFillLoading: boolean;
  onOpenAutoFill: () => void;
  requirementSlots: PlanRequirementSlot[];
}) {
  const [programRequirements, setProgramRequirements] = useState<
    ProgramRequirements[]
  >([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(
    new Set(),
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCourse, setSelectedCourse] = useState<CourseSelection | null>(
    null,
  );
  const programKey = programs
    .map(({ program, role }) => `${program.id}:${role}`)
    .join(",");
  const major = programs.find(({ role }) => role === "MAJOR") ?? programs[0];
  const tabs = programRequirements.map(({ tab }) => tab);
  const activeTab =
    tabs.find(({ id }) => id === activeTabId) ?? tabs[0] ?? null;
  const activeRequirements = programRequirements.find(
    ({ tab }) => tab.id === activeTab?.id,
  );

  useEffect(() => {
    setActiveTabId((current) =>
      current?.startsWith("program-") &&
      programs.some(({ program }) => `program-${program.id}` === current)
        ? current
        : (major ? `program-${major.program.id}` : null),
    );
  }, [programKey, major?.program.id]);

  useEffect(() => {
    let cancelled = false;
    if (!programs.length) {
      setProgramRequirements([]);
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    setError(null);
    Promise.all(programs.map(loadProgramRequirements))
      .then(async (result) => {
        if (major) {
          try {
            result.unshift(await loadGeneralEducationRequirements(major));
          } catch {
            // Some catalog programs do not have a GE program assigned.
          }
        }
        if (!cancelled) {
          setProgramRequirements(result);
        }
      })
      .catch((requestError) => {
        if (!cancelled)
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Unable to load degree requirements",
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [programKey]);

  const selectedGroups = useMemo(
    () => activeRequirements?.groups ?? [],
    [activeRequirements],
  );
  const statusByCourseId = useMemo(
    () => new Map(plannedCourses.map(({ id, status }) => [id, status])),
    [plannedCourses],
  );
  const overallProgress = useMemo(
    () => overallCourseStatusProgress(selectedGroups, statusByCourseId),
    [selectedGroups, statusByCourseId],
  );

  function toggleGroup(id: string) {
    setExpandedGroupIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <aside className="card requirements-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Degree audit</p>
          <h2>Requirements</h2>
        </div>
        <span className="result-count">
          {programs.length === 1
            ? "Selected program"
            : `${programs.length} programs`}
        </span>
      </div>
      <div className="auto-fill-actions">
        <button className="secondary-button" type="button" disabled={!canAutoFill || loading || autoFillLoading}
          onClick={onOpenAutoFill}>
          {autoFill.loading ? "Preparing preview…" : "Auto-fill courses"}
        </button>
        {!canAutoFill && <p className="muted">Sign in to auto-fill from the catalog.</p>}
      </div>
      {requirementSlots.length > 0 && (
        <div className="requirement-choice-summary">
          <span>
            {requirementSlots.filter((slot) => slot.status === "OPEN").length} choice{requirementSlots.filter((slot) => slot.status === "OPEN").length === 1 ? "" : "s"} still need attention
          </span>
          <button className="text-button" type="button" onClick={onOpenAutoFill}>
            Review choices
          </button>
        </div>
      )}
      {autoFill.error && <p className="error-message" role="alert">{autoFill.error}</p>}
      {tabs.length > 0 && (
        <div
          className="program-tabs"
          role="tablist"
          aria-label="Requirement categories"
        >
          {tabs.map((tab) => {
            const selected = tab.id === activeTab?.id;
            return (
              <button
                className="program-tab"
                type="button"
                role="tab"
                key={tab.id}
                id={`program-tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`program-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTabId(tab.id)}
              >
                <span>{tab.label}</span>
                <strong>{tab.program.name}</strong>
              </button>
            );
          })}
        </div>
      )}
      {loading && <p className="muted">Loading requirements…</p>}
      {error && <p className="error-message">{error}</p>}
      {!loading && !error && !activeTab && (
        <p className="muted">Choose a plan to view its requirements.</p>
      )}
      {!loading && !error && activeTab && (
        <div
          className="program-requirements"
          role="tabpanel"
          id={`program-panel-${activeTab.id}`}
          aria-labelledby={`program-tab-${activeTab.id}`}
        >
          {overallProgress.target > 0 && (
            <div className="requirement-overview">
              <div className="requirement-overview__header">
                <strong>{activeTab.label} progress</strong>
                <span>
                  {overallProgress.completed + overallProgress.planned} of{" "}
                  {overallProgress.target} courses
                </span>
              </div>
              <RequirementProgressBar progress={overallProgress} />
              <ul className="requirement-overview__legend">
                <li className="requirement-overview__legend-item--completed">
                  Completed ({overallProgress.completed})
                </li>
                <li className="requirement-overview__legend-item--planned">
                  Planned ({overallProgress.planned})
                </li>
                <li className="requirement-overview__legend-item--remaining">
                  Still to plan ({overallProgress.remaining})
                </li>
              </ul>
            </div>
          )}
          {selectedGroups.length ? (
            selectedGroups.map((group) => (
              <RequirementGroupView
                key={group.id}
                group={group}
                statusByCourseId={statusByCourseId}
                expandedGroupIds={expandedGroupIds}
                onToggle={toggleGroup}
                onSelectCourse={(course, creditsOverride, minGrade) =>
                  setSelectedCourse({ course, creditsOverride, minGrade })
                }
              />
            ))
          ) : (
            <p className="requirement-empty muted">
              No requirements found for this program.
            </p>
          )}
        </div>
      )}
      {selectedCourse && (
        <CourseDetailsModal
          course={selectedCourse.course}
          creditsOverride={selectedCourse.creditsOverride}
          minGrade={selectedCourse.minGrade}
          onClose={() => setSelectedCourse(null)}
          onPlan={(course) => {
            setSelectedCourse(null);
            onPlanCourse(course);
          }}
        />
      )}
    </aside>
  );
}
