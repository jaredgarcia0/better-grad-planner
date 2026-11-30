import { useEffect, useState, type DragEvent } from "react";
import {
  Course,
  Department,
  listCourses,
  listDepartments,
} from "../api/client";

type CourseSearchProps = {
  plannedCourseIds: Set<string>;
  onAdd: (course: Course) => void;
};

function startCourseDrag(event: DragEvent<HTMLElement>, course: Course): void {
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData("application/bgp-course", JSON.stringify(course));
}

export function CourseSearch({ plannedCourseIds, onAdd }: CourseSearchProps) {
  const [query, setQuery] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [credits, setCredits] = useState("");
  const [departments, setDepartments] = useState<Department[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listDepartments()
      .then((result) => setDepartments(result.data))
      .catch(() => setDepartments([]));
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const result = await listCourses(query, 1, {
          departmentId: departmentId || undefined,
          credits: credits ? Number(credits) : undefined,
        });
        setCourses(result.data);
        setTotal(result.pagination.total);
        setPage(result.pagination.page);
      } catch (requestError) {
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Unable to load courses",
        );
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, departmentId, credits]);

  async function loadMoreCourses() {
    setLoadingMore(true);
    setError(null);
    try {
      const result = await listCourses(query, page + 1, {
        departmentId: departmentId || undefined,
        credits: credits ? Number(credits) : undefined,
      });
      setCourses((current) => [...current, ...result.data]);
      setPage(result.pagination.page);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Unable to load more courses",
      );
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="card course-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Catalog</p>
          <h2>Find a course</h2>
        </div>
        <span className="result-count">{total} results</span>
      </div>
      <label className="search-box">
        <span aria-hidden="true">⌕</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by course code or title"
        />
      </label>
      <div className="course-filters">
        <label>
          <span>Department</span>
          <select value={departmentId} onChange={(event) => setDepartmentId(event.target.value)}>
            <option value="">All departments</option>
            {departments.map((department) => (
              <option value={department.id} key={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Credits</span>
          <select value={credits} onChange={(event) => setCredits(event.target.value)}>
            <option value="">Any credits</option>
            {[0.5, 1, 2, 3, 4, 5].map((value) => (
              <option value={value} key={value}>
                {value} {value === 1 ? "credit" : "credits"}
              </option>
            ))}
          </select>
        </label>
      </div>
      {loading && <p className="muted">Loading courses…</p>}
      {error && (
        <p className="error-message">
          {error}. Is the backend running on port 3000?
        </p>
      )}
      {!loading && !error && (
        <div className="course-list">
          {courses.map((course) => (
            <article
              className="course-row"
              key={course.id}
              draggable={!plannedCourseIds.has(course.id)}
              onDragStart={(event) => startCourseDrag(event, course)}
            >
              <div>
                <strong>{course.code}</strong>
                <p>{course.title}</p>
                <small className="course-meta">
                  {course.department?.name || course.department?.code || "Department not listed"}{" "}
                  · {course.credits} {course.credits === 1 ? "credit" : "credits"}
                </small>
              </div>
              <button
                className="add-course-button"
                type="button"
                onClick={() => onAdd(course)}
                disabled={plannedCourseIds.has(course.id)}
              >
                {plannedCourseIds.has(course.id) ? "Added" : "+ Add"}
              </button>
            </article>
          ))}
          {courses.length === 0 && (
            <p className="muted">No courses matched your search.</p>
          )}
          {courses.length > 0 && courses.length < total && (
            <button
              className="load-more-button"
              type="button"
              onClick={loadMoreCourses}
              disabled={loadingMore}
            >
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
