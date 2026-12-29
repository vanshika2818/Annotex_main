import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { AppError } from '../middlewares/errorHandler.js';
import { divideLamports, lamportsToSol, solToLamports } from '../lib/rewards.js';
import { isAnnotationRewardEligible } from '../lib/reward-eligibility.js';

type CalculatedPayout = {
  payoutId: string;
  recipientId: string;
  datasetId: string;
  sourceId: string;
  kind: 'annotation' | 'validation';
  amountLamports: string;
  amountSOL: number;
};

export class PayoutService {
  private async refreshUserEarnings(userIds: string[]) {
    for (const userId of [...new Set(userIds)]) {
      const [annotations, validations] = await Promise.all([
        prisma.payout.aggregate({
          where: { contributorId: userId, status: { in: ['pending', 'processing', 'completed'] } },
          _sum: { amountSOL: true },
        }),
        prisma.validationPayout.aggregate({
          where: { validatorId: userId, status: { in: ['pending', 'processing', 'completed'] } },
          _sum: { amountSOL: true },
        }),
      ]);
      await prisma.user.update({
        where: { id: userId },
        data: { totalEarnings: (annotations._sum.amountSOL ?? 0) + (validations._sum.amountSOL ?? 0) },
      });
    }
  }

  async calculatePayouts(datasetId?: string) {
    const legacyLabels = await prisma.label.findMany({
      where: {
        isAccepted: true,
        task: {
          ...(datasetId ? { datasetId } : {}),
          dataset: { rewardPolicyVersion: 'legacy_contributor_only' },
        },
      },
      include: { task: { include: { dataset: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const labelsByRecord = new Map<string, typeof legacyLabels>();
    for (const label of legacyLabels) {
      if (!isAnnotationRewardEligible({
        accepted: label.isAccepted,
        datasetOwnerId: label.task.dataset.createdById,
        annotatorId: label.contributorId,
      })) continue;
      const key = label.recordId ?? `${label.task.datasetId}:${label.taskId}`;
      labelsByRecord.set(key, [...(labelsByRecord.get(key) ?? []), label]);
    }

    const calculated: CalculatedPayout[] = [];
    const touchedUserIds: string[] = [];
    for (const labels of labelsByRecord.values()) {
      const amountSOL = labels[0].task.dataset.rewardPerRecord / labels.length;
      for (const label of labels) {
        // Legacy rows remain byte-for-byte intact, including completed payout amounts.
        const existing = await prisma.payout.findUnique({ where: { labelId: label.id } });
        if (existing) continue;
        try {
          const payout = await prisma.payout.create({
            data: {
              amountSOL,
              contributorId: label.contributorId,
              datasetId: label.task.datasetId,
              labelId: label.id,
              kind: 'annotation',
              status: 'pending',
            },
          });
          touchedUserIds.push(payout.contributorId);
          calculated.push({
            payoutId: payout.id,
            recipientId: payout.contributorId,
            datasetId: payout.datasetId,
            sourceId: label.id,
            kind: 'annotation',
            amountLamports: solToLamports(amountSOL.toFixed(9)).toString(),
            amountSOL: payout.amountSOL,
          });
        } catch (error) {
          if ((error as { code?: string }).code !== 'P2002') throw error;
        }
      }
    }

    const splitTasks = await prisma.task.findMany({
      where: {
        ...(datasetId ? { datasetId } : {}),
        dataset: { rewardPolicyVersion: 'split_80_20_v1' },
      },
      include: {
        dataset: true,
        labels: {
          include: { validationReview: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
      orderBy: [{ datasetId: 'asc' }, { recordId: 'asc' }, { id: 'asc' }],
    });

    const tasksByRecord = new Map<string, typeof splitTasks>();
    for (const task of splitTasks) {
      const recordKey = `${task.datasetId}:${task.recordId ?? task.id}`;
      tasksByRecord.set(recordKey, [...(tasksByRecord.get(recordKey) ?? []), task]);
    }

    for (const tasks of tasksByRecord.values()) {
      const dataset = tasks[0].dataset;
      if (
        tasks.some((task) => !task.reviewsFinalizedAt || task.rewardsFinalizedAt) ||
        dataset.totalRecords <= 0 ||
        dataset.contributorPoolLamports === null ||
        dataset.validatorPoolLamports === null
      ) continue;

      const labels = tasks.flatMap((task) => task.labels);
      const eligibleAnnotations = labels
        .filter((label) => isAnnotationRewardEligible({
          accepted: label.isAccepted,
          datasetOwnerId: dataset.createdById,
          annotatorId: label.contributorId,
        }))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
      const eligibleReviews = labels
        .flatMap((label) => label.validationReview ? [{ label, review: label.validationReview }] : [])
        .filter(({ review, label }) =>
          review.rewardEligible &&
          review.reviewerId !== dataset.createdById &&
          review.reviewerId !== label.contributorId
        )
        .sort((a, b) => a.review.reviewedAt.getTime() - b.review.reviewedAt.getTime() || a.review.id.localeCompare(b.review.id));

      const recordContributorBudget = dataset.contributorPoolLamports / BigInt(dataset.totalRecords);
      const recordValidatorBudget = dataset.validatorPoolLamports / BigInt(dataset.totalRecords);
      const annotationShares = divideLamports(recordContributorBudget, eligibleAnnotations.length);
      const reviewShares = divideLamports(recordValidatorBudget, eligibleReviews.length);

      await prisma.$transaction(async (tx) => {
        const claim = await tx.task.updateMany({
          where: {
            id: { in: tasks.map((task) => task.id) },
            reviewsFinalizedAt: { not: null },
            rewardsFinalizedAt: null,
          },
          data: { rewardsFinalizedAt: new Date() },
        });
        if (claim.count !== tasks.length) throw new AppError('Record rewards were already finalized concurrently', 409);

        const allReviewIds = labels.flatMap((label) => label.validationReview ? [label.validationReview.id] : []);
        if (allReviewIds.length > 0) {
          await tx.validationReview.updateMany({
            where: { id: { in: allReviewIds }, rewardFinalizedAt: null },
            data: { rewardFinalizedAt: new Date() },
          });
        }

        for (const [index, label] of eligibleAnnotations.entries()) {
          const amountLamports = annotationShares[index];
          if (amountLamports <= 0n) continue;
          const payout = await tx.payout.upsert({
            where: { labelId: label.id },
            update: {},
            create: {
              amountSOL: lamportsToSol(amountLamports),
              amountLamports,
              contributorId: label.contributorId,
              datasetId: dataset.id,
              labelId: label.id,
              kind: 'annotation',
              status: 'pending',
            },
          });
          touchedUserIds.push(payout.contributorId);
          calculated.push({
            payoutId: payout.id,
            recipientId: payout.contributorId,
            datasetId: payout.datasetId,
            sourceId: label.id,
            kind: 'annotation',
            amountLamports: (payout.amountLamports ?? amountLamports).toString(),
            amountSOL: payout.amountSOL,
          });
        }

        for (const [index, eligible] of eligibleReviews.entries()) {
          const amountLamports = reviewShares[index];
          if (amountLamports <= 0n) continue;
          const payout = await tx.validationPayout.upsert({
            where: { reviewId: eligible.review.id },
            update: {},
            create: {
              amountSOL: lamportsToSol(amountLamports),
              amountLamports,
              validatorId: eligible.review.reviewerId,
              datasetId: dataset.id,
              reviewId: eligible.review.id,
              status: 'pending',
            },
          });
          touchedUserIds.push(payout.validatorId);
          calculated.push({
            payoutId: payout.id,
            recipientId: payout.validatorId,
            datasetId: payout.datasetId,
            sourceId: eligible.review.id,
            kind: 'validation',
            amountLamports: payout.amountLamports.toString(),
            amountSOL: payout.amountSOL,
          });
        }
      }, { isolationLevel: 'Serializable' });
    }

    await this.refreshUserEarnings(touchedUserIds);
    const totalLamports = calculated.reduce((sum, payout) => sum + BigInt(payout.amountLamports), 0n);
    logger.info(`Calculated reward payouts: ${calculated.length}`);
    return {
      payouts: calculated,
      totalPayouts: calculated.length,
      totalAmountLamports: totalLamports.toString(),
      totalAmountSOL: lamportsToSol(totalLamports),
      annotationPayouts: calculated.filter((payout) => payout.kind === 'annotation').length,
      validationPayouts: calculated.filter((payout) => payout.kind === 'validation').length,
    };
  }

  async getUserPayouts(userId: string) {
    const [annotations, validations, reviews] = await Promise.all([
      prisma.payout.findMany({
        where: { contributorId: userId },
        include: { dataset: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.validationPayout.findMany({
        where: { validatorId: userId },
        include: {
          dataset: { select: { id: true, name: true } },
          review: { select: { decision: true, reviewedAt: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.validationReview.count({ where: { reviewerId: userId } }),
    ]);
    const payouts = [
      ...annotations.map((payout) => ({ ...payout, kind: 'annotation' as const })),
      ...validations.map((payout) => ({ ...payout, kind: 'validation' as const })),
    ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const statusTotal = (status: string) => payouts
      .filter((payout) => payout.status === status)
      .reduce((sum, payout) => sum + BigInt(payout.amountLamports ?? solToLamports(payout.amountSOL.toFixed(9))), 0n);
    return {
      payouts: payouts.map((payout) => ({
        ...payout,
        amountLamports: (payout.amountLamports ?? solToLamports(payout.amountSOL.toFixed(9))).toString(),
      })),
      completedReviewCount: reviews,
      pendingLamports: statusTotal('pending').toString(),
      processingLamports: statusTotal('processing').toString(),
      completedLamports: statusTotal('completed').toString(),
    };
  }

  async getContributorPendingPayouts(contributorId: string) {
    const summary = await this.getUserPayouts(contributorId);
    const pending = BigInt(summary.pendingLamports) + BigInt(summary.processingLamports);
    return {
      ...summary,
      totalPendingSOL: lamportsToSol(pending),
      totalPendingCount: summary.payouts.filter((payout) => payout.status === 'pending' || payout.status === 'processing').length,
    };
  }
}
