-- Protect catalog choice cardinality even when catalog data is imported
-- outside the HTTP validation layer.
ALTER TABLE "RequirementGroup"
  ADD CONSTRAINT "RequirementGroup_minCourses_positive"
  CHECK ("minCourses" IS NULL OR "minCourses" >= 1),
  ADD CONSTRAINT "RequirementGroup_maxCourses_positive"
  CHECK ("maxCourses" IS NULL OR "maxCourses" >= 1),
  ADD CONSTRAINT "RequirementGroup_course_bounds_valid"
  CHECK ("minCourses" IS NULL OR "maxCourses" IS NULL OR "minCourses" <= "maxCourses");
