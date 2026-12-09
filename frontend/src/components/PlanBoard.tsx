import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { Course } from "../api/client";
import { courseStatuses, type CourseStatus } from "../courseStatus";
import {
  plannerYears,
  listPlanTerms,
  getAcademicYearId,
} from "../plannerTerms";

export type PlannedCourse = Course & { termId: string; status: CourseStatus };
type PlanBoardProps = {
  courses: PlannedCourse[];
  onRemove: (courseId: string) => void;
  onMove: (courseId: string, termId: string) => void;
  onStatusChange: (courseId: string, status: CourseStatus) => void;
  onPlace: (course: Course, termId: string) => void;
  startTerm: string;
  endTerm: string;
  planningSeasons: ("winter" | "spring" | "fall")[];
  prerequisiteIssues: Record<string, string[]>;
  onShowPrerequisiteIssue: (course: PlannedCourse) => void;
  onShowCourseDetails: (course: PlannedCourse) => void;
};

const EDGE_SCROLL_ZONE = 160;
const MAX_EDGE_SCROLL_SPEED = 24;

function readDraggedCourse(event: ReactDragEvent<HTMLElement>): Course | null {
  const payload = event.dataTransfer.getData("application/bgp-course");
  if (!payload) return null;
  try {
    return JSON.parse(payload) as Course;
  } catch {
    return null;
  }
}

export function PlanBoard({
  courses,
  onRemove,
  onMove,
  onStatusChange,
  onPlace,
  startTerm,
  endTerm,
  planningSeasons,
  prerequisiteIssues,
  onShowPrerequisiteIssue,
  onShowCourseDetails,
}: PlanBoardProps) {
  const edgeScrollFrame = useRef<number | null>(null);
  const edgeScrollDirection = useRef(0);
  const edgeScrollSpeed = useRef(0);

  useEffect(() => {
    function stopEdgeScroll() {
      edgeScrollDirection.current = 0;
      if (edgeScrollFrame.current !== null) {
        window.cancelAnimationFrame(edgeScrollFrame.current);
        edgeScrollFrame.current = null;
      }
    }

    function scrollAtEdge() {
      if (!edgeScrollDirection.current) {
        edgeScrollFrame.current = null;
        return;
      }
      window.scrollBy(0, edgeScrollDirection.current * edgeScrollSpeed.current);
      edgeScrollFrame.current = window.requestAnimationFrame(scrollAtEdge);
    }

    function handleDragOver(event: DragEvent) {
      if (!Array.from(event.dataTransfer?.types ?? []).includes("application/bgp-course")) {
        stopEdgeScroll();
        return;
      }

      const distanceFromTop = event.clientY;
      const distanceFromBottom = window.innerHeight - event.clientY;
      let direction = 0;
      let distanceIntoZone = 0;
      if (distanceFromTop < EDGE_SCROLL_ZONE) {
        direction = -1;
        distanceIntoZone = EDGE_SCROLL_ZONE - distanceFromTop;
      } else if (distanceFromBottom < EDGE_SCROLL_ZONE) {
        direction = 1;
        distanceIntoZone = EDGE_SCROLL_ZONE - distanceFromBottom;
      }

      if (!direction) {
        stopEdgeScroll();
        return;
      }

      edgeScrollDirection.current = direction;
      edgeScrollSpeed.current = Math.max(
        4,
        Math.ceil((distanceIntoZone / EDGE_SCROLL_ZONE) * MAX_EDGE_SCROLL_SPEED),
      );
      if (edgeScrollFrame.current === null) {
        edgeScrollFrame.current = window.requestAnimationFrame(scrollAtEdge);
      }
    }

    document.addEventListener("dragover", handleDragOver);
    document.addEventListener("drop", stopEdgeScroll);
    document.addEventListener("dragend", stopEdgeScroll);
    return () => {
      document.removeEventListener("dragover", handleDragOver);
      document.removeEventListener("drop", stopEdgeScroll);
      document.removeEventListener("dragend", stopEdgeScroll);
      stopEdgeScroll();
    };
  }, []);

  const allTerms = listPlanTerms();
  const startIndex = startTerm
    ? Math.max(
        allTerms.findIndex((term) => term.id === startTerm),
        0,
      )
    : 0;
  const endMatch = endTerm
    ? allTerms.findIndex((term) => term.id === endTerm)
    : allTerms.length - 1;
  const endIndex = endMatch < startIndex ? startIndex : endMatch;
  const availableTermIds = new Set(
    allTerms.slice(startIndex, endIndex + 1)
      .filter((term) => planningSeasons.includes(term.id.split("-")[0] as "winter" | "spring" | "fall"))
      .map((term) => term.id),
  );
  const availableYears = plannerYears
    .map((year) => ({
      ...year,
      terms: year.terms.filter((term) => availableTermIds.has(term.id)),
    }))
    .filter((year) => year.terms.length > 0);
  const selectableTerms = allTerms.slice(startIndex, endIndex + 1);
  const firstAvailableTerm = selectableTerms[0]?.id ?? "fall-2026";
  const [expandedYears, setExpandedYears] = useState<Record<string, boolean>>(
    () => ({ [getAcademicYearId(startTerm || firstAvailableTerm)]: true }),
  );
  const totalCredits = courses.reduce(
    (total, course) => total + course.credits,
    0,
  );
  const toggleYear = (yearId: string) =>
    setExpandedYears((current) => ({ ...current, [yearId]: !current[yearId] }));

  return (
    <section className="planner-section" id="planner">
      <div className="planner-header">
        <div>
          <p className="eyebrow">Your roadmap</p>
          <h2>Build your plan</h2>
          <p className="muted">
            Drag courses into a semester, choose a semester from the dropdown,
            or use the add button in the catalog.
          </p>
        </div>
        <div className="plan-total">
          <strong>{totalCredits}</strong>
          <span>planned credits</span>
        </div>
      </div>
      <div className="year-list">
        {availableYears.map((year) => (
          <section className="year-section" key={year.id}>
            <button
              className="year-toggle"
              type="button"
              onClick={() => toggleYear(year.id)}
              aria-expanded={Boolean(expandedYears[year.id])}
            >
              <span>
                <strong>{year.label}</strong>
                <small>
                  {year.terms.reduce(
                    (total, term) =>
                      total +
                      courses.filter((course) => course.termId === term.id)
                        .length,
                    0,
                  )}{" "}
                  courses planned
                </small>
              </span>
              <b aria-hidden="true">{expandedYears[year.id] ? "⌃" : "⌄"}</b>
            </button>
            {expandedYears[year.id] && (
              <div className="term-grid">
                {year.terms.map((term) => {
                  const termCourses = courses.filter(
                    (course) => course.termId === term.id,
                  );
                  const termCredits = termCourses.reduce(
                    (total, course) => total + course.credits,
                    0,
                  );
                  return (
                    <article
                      className="term-card"
                      key={term.id}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        const course = readDraggedCourse(event);
                        if (course) onPlace(course, term.id);
                      }}
                    >
                      <div className="term-heading">
                        <div>
                          <strong>{term.label}</strong>
                          <span>{term.date}</span>
                        </div>
                        <b>{termCredits} cr</b>
                      </div>
                      <div className="term-courses">
                        {termCourses.map((course) => {
                          const hasIssue =
                            prerequisiteIssues[course.id]?.length;
                          return (
                            <div
                              className={`planned-course${hasIssue ? " has-prerequisite-issue" : ""}`}
                              key={course.id}
                              draggable
                              role="button"
                              tabIndex={0}
                              onClick={() => onShowCourseDetails(course)}
                              onKeyDown={(event) => {
                                // Leave keys pressed in the card's own controls to them.
                                if (event.target !== event.currentTarget) return;
                                if (
                                  (event.key === "Enter" || event.key === " ")
                                ) {
                                  event.preventDefault();
                                  onShowCourseDetails(course);
                                }
                              }}
                              onDragStart={(event) => {
                                event.dataTransfer.effectAllowed = "move";
                                event.dataTransfer.setData(
                                  "application/bgp-course",
                                  JSON.stringify(course),
                                );
                              }}
                            >
                              <div className="planned-course-info">
                                <strong>{course.code}</strong>
                                <span>{course.title}</span>
                                <small className="planned-course-meta">
                                  {course.department?.name || course.department?.code || "Department not listed"}{" "}
                                  · {course.credits} {course.credits === 1 ? "credit" : "credits"}
                                </small>
                              </div>
                              {hasIssue ? (
                                <button
                                  type="button"
                                  className="prerequisite-warning"
                                  aria-label={`View prerequisite issue for ${course.code}`}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onShowPrerequisiteIssue(course);
                                  }}
                                >
                                  !
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onRemove(course.id);
                                }}
                                aria-label={`Remove ${course.code}`}
                              >
                                ×
                              </button>
                              <div
                                className="planned-course-controls"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <select
                                  className="planned-course-term"
                                  aria-label={`Move ${course.code} to another semester`}
                                  value={course.termId}
                                  onChange={(event) =>
                                    onMove(course.id, event.target.value)
                                  }
                                >
                                  {selectableTerms.map((option) => (
                                    <option value={option.id} key={option.id}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  className="planned-course-term planned-course-status"
                                  data-status={course.status}
                                  aria-label={`Status of ${course.code}`}
                                  value={course.status}
                                  onChange={(event) =>
                                    onStatusChange(
                                      course.id,
                                      event.target.value as CourseStatus,
                                    )
                                  }
                                >
                                  {courseStatuses.map((option) => (
                                    <option value={option.id} key={option.id}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          );
                        })}
                        {termCourses.length === 0 && (
                          <div className="empty-term">Add a course here</div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </div>
    </section>
  );
}
