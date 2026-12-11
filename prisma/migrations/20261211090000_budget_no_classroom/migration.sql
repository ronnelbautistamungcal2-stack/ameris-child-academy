-- A budget with no classroom is for the whole center (client sheet 10-29 (15), row 9).
ALTER TABLE "ClassroomBudget" ALTER COLUMN "classRoomId" DROP NOT NULL;
