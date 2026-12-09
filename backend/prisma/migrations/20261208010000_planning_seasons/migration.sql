ALTER TABLE "DegreePlan"
ADD COLUMN "planningSeasons" TEXT[] NOT NULL DEFAULT ARRAY['winter', 'spring'];
