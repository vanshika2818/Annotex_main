-- AlterTable
ALTER TABLE "datasets" ADD COLUMN     "approvalStatus" TEXT NOT NULL DEFAULT 'approved',
ADD COLUMN     "budgetAuthorizedAt" TIMESTAMP(3),
ADD COLUMN     "budgetAuthorizedById" UUID,
ADD COLUMN     "budgetAuthorizedContributorLamports" BIGINT,
ADD COLUMN     "budgetAuthorizedLamports" BIGINT,
ADD COLUMN     "budgetAuthorizedValidatorLamports" BIGINT,
ADD COLUMN     "contributorPoolLamports" BIGINT,
ADD COLUMN     "contributorRewardBps" INTEGER NOT NULL DEFAULT 8000,
ADD COLUMN     "rewardPolicyVersion" TEXT NOT NULL DEFAULT 'legacy_contributor_only',
ADD COLUMN     "totalRewardLamports" BIGINT,
ADD COLUMN     "validatorPoolLamports" BIGINT;

-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "reviewsFinalizedAt" TIMESTAMP(3),
ADD COLUMN     "rewardsFinalizedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "payouts" ADD COLUMN     "amountLamports" BIGINT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'annotation',
ADD COLUMN     "payoutRequestId" UUID;

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "amountLamports" BIGINT;

-- CreateTable
CREATE TABLE "validation_reviews" (
    "id" UUID NOT NULL,
    "labelId" UUID NOT NULL,
    "reviewerId" UUID NOT NULL,
    "datasetId" UUID NOT NULL,
    "decision" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rewardEligible" BOOLEAN NOT NULL DEFAULT false,
    "rewardFinalizedAt" TIMESTAMP(3),

    CONSTRAINT "validation_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "validation_payouts" (
    "id" UUID NOT NULL,
    "amountSOL" DOUBLE PRECISION NOT NULL,
    "amountLamports" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "txHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "validatorId" UUID NOT NULL,
    "datasetId" UUID NOT NULL,
    "reviewId" UUID NOT NULL,
    "payoutRequestId" UUID,

    CONSTRAINT "validation_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_requests" (
    "id" UUID NOT NULL,
    "transactionId" UUID NOT NULL,
    "recipientId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "walletAddress" TEXT NOT NULL,
    "amountLamports" BIGINT NOT NULL,
    "payoutKind" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "payout_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "validation_reviews_labelId_key" ON "validation_reviews"("labelId");

-- CreateIndex
CREATE INDEX "validation_reviews_reviewerId_reviewedAt_idx" ON "validation_reviews"("reviewerId", "reviewedAt");

-- CreateIndex
CREATE INDEX "validation_reviews_datasetId_reviewedAt_idx" ON "validation_reviews"("datasetId", "reviewedAt");

-- CreateIndex
CREATE UNIQUE INDEX "validation_payouts_reviewId_key" ON "validation_payouts"("reviewId");

-- CreateIndex
CREATE INDEX "validation_payouts_validatorId_status_idx" ON "validation_payouts"("validatorId", "status");

-- CreateIndex
CREATE INDEX "validation_payouts_datasetId_idx" ON "validation_payouts"("datasetId");

-- CreateIndex
CREATE UNIQUE INDEX "payout_requests_transactionId_key" ON "payout_requests"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "payout_requests_reference_key" ON "payout_requests"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "payout_requests_idempotencyKey_key" ON "payout_requests"("idempotencyKey");

-- CreateIndex
CREATE INDEX "payout_requests_recipientId_status_idx" ON "payout_requests"("recipientId", "status");

-- AddForeignKey
ALTER TABLE "datasets" ADD CONSTRAINT "datasets_budgetAuthorizedById_fkey" FOREIGN KEY ("budgetAuthorizedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_payoutRequestId_fkey" FOREIGN KEY ("payoutRequestId") REFERENCES "payout_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_reviews" ADD CONSTRAINT "validation_reviews_labelId_fkey" FOREIGN KEY ("labelId") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_reviews" ADD CONSTRAINT "validation_reviews_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_reviews" ADD CONSTRAINT "validation_reviews_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_payouts" ADD CONSTRAINT "validation_payouts_validatorId_fkey" FOREIGN KEY ("validatorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_payouts" ADD CONSTRAINT "validation_payouts_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "datasets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_payouts" ADD CONSTRAINT "validation_payouts_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "validation_reviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validation_payouts" ADD CONSTRAINT "validation_payouts_payoutRequestId_fkey" FOREIGN KEY ("payoutRequestId") REFERENCES "payout_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

