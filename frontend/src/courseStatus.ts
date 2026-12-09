export const courseStatuses = [
  { id: "PLANNED", label: "Planned" },
  { id: "IN_PROGRESS", label: "In progress" },
  { id: "COMPLETED", label: "Completed" },
] as const;

export type CourseStatus = (typeof courseStatuses)[number]["id"];

/** Plans saved before statuses existed have none; treat those courses as planned. */
export function normalizeCourseStatus(value: unknown): CourseStatus {
  return courseStatuses.find(({ id }) => id === value)?.id ?? "PLANNED";
}

export function getCourseStatusLabel(status: CourseStatus) {
  return courseStatuses.find(({ id }) => id === status)!.label;
}
