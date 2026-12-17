-- AlterTable
ALTER TABLE "FormSubmission" ADD COLUMN     "signedPdfFile" TEXT,
ADD COLUMN     "signedPdfSha256" TEXT,
ADD COLUMN     "sourcePdfSha256" TEXT;

-- AlterTable
ALTER TABLE "FormTemplate" ADD COLUMN     "signLayout" JSONB,
ADD COLUMN     "signersRequired" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "FormSignature" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "signerId" TEXT,
    "signerOrder" INTEGER NOT NULL DEFAULT 1,
    "signedName" TEXT NOT NULL,
    "signerEmail" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "image" TEXT NOT NULL,
    "values" JSONB,
    "consentText" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormSignature_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FormSignature_signerId_idx" ON "FormSignature"("signerId");

-- CreateIndex
CREATE UNIQUE INDEX "FormSignature_submissionId_signerOrder_key" ON "FormSignature"("submissionId", "signerOrder");

-- AddForeignKey
ALTER TABLE "FormSignature" ADD CONSTRAINT "FormSignature_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "FormSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormSignature" ADD CONSTRAINT "FormSignature_signerId_fkey" FOREIGN KEY ("signerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

