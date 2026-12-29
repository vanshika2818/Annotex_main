import type { Application } from 'express';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import request from 'supertest';

import { disconnectPrisma, prisma } from '../config/prisma.js';
import { DatasetService } from '../services/dataset.service.js';
import { PayoutService } from '../services/payout.service.js';
import { BlockchainService } from '../services/blockchain.service.js';
import { UserRole } from '../types/index.js';
import { seedUser, type SeededUser } from './helpers/testData.js';
import { mockSolanaState, resetMockSolana } from './mocks/solanaWeb3.js';

describe('validator rewards and payouts', () => {
  let app: Application;
  let admin: SeededUser;
  let owner: SeededUser;
  let validator: SeededUser;
  let contributor: SeededUser;
  let secondContributor: SeededUser;

  beforeAll(async () => {
    const { createTestApp } = await import('./helpers/createTestApp.js');
    app = await createTestApp();
    [admin, owner, validator, contributor, secondContributor] = await Promise.all([
      seedUser(UserRole.ADMIN),
      seedUser(UserRole.VALIDATOR),
      seedUser(UserRole.VALIDATOR),
      seedUser(UserRole.CONTRIBUTOR),
      seedUser(UserRole.CONTRIBUTOR),
    ]);
    resetMockSolana();
  });

  afterAll(async () => {
    const userIds = [admin.id, owner.id, validator.id, contributor.id, secondContributor.id];
    await prisma.payoutRequest.deleteMany({ where: { recipientId: { in: userIds } } });
    await prisma.transaction.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.dataset.deleteMany({ where: { createdById: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await disconnectPrisma();
  });

  async function createDataset(params: {
    ownerId: string;
    name: string;
    approvalStatus?: string;
    budget?: bigint;
    contributorPool?: bigint;
    validatorPool?: bigint;
    policy?: string;
  }) {
    const budget = params.budget ?? 101n;
    const contributorPool = params.contributorPool ?? 81n;
    const validatorPool = params.validatorPool ?? 20n;
    return prisma.dataset.create({
      data: {
        name: params.name,
        format: 'json',
        filePath: 'test-only',
        totalRecords: 1,
        totalRewardSOL: Number(budget) / 1_000_000_000,
        rewardPerRecord: Number(contributorPool) / 1_000_000_000,
        rewardPolicyVersion: params.policy ?? 'split_80_20_v1',
        contributorRewardBps: 8_000,
        totalRewardLamports: budget,
        contributorPoolLamports: contributorPool,
        validatorPoolLamports: validatorPool,
        approvalStatus: params.approvalStatus ?? 'approved',
        budgetAuthorizedLamports: params.approvalStatus === 'pending' ? null : budget,
        budgetAuthorizedContributorLamports: params.approvalStatus === 'pending' ? null : contributorPool,
        budgetAuthorizedValidatorLamports: params.approvalStatus === 'pending' ? null : validatorPool,
        budgetAuthorizedById: params.approvalStatus === 'pending' ? null : admin.id,
        budgetAuthorizedAt: params.approvalStatus === 'pending' ? null : new Date(),
        createdById: params.ownerId,
      },
    });
  }

  it('records review identity, blocks self-validation, excludes owners, and finalizes accepted and rejected rewards within budget', async () => {
    const dataset = await createDataset({ ownerId: owner.id, name: `validator-reward-${Date.now()}` });
    const record = await prisma.dataRecord.create({ data: { datasetId: dataset.id, recordNumber: 1, rawData: { text: 'example' } } });
    const task = await prisma.task.create({
      data: {
        title: 'validation reward test', description: 'test', status: 'labeled', reward: dataset.rewardPerRecord,
        requiredLabels: 4, submittedLabels: 4, datasetId: dataset.id, recordId: record.id,
      },
    });
    const labels = await Promise.all([
      prisma.label.create({ data: { taskId: task.id, recordId: record.id, contributorId: contributor.id, value: 'good' } }),
      prisma.label.create({ data: { taskId: task.id, recordId: record.id, contributorId: owner.id, value: 'owner work' } }),
      prisma.label.create({ data: { taskId: task.id, recordId: record.id, contributorId: secondContributor.id, value: 'quality check' } }),
      prisma.label.create({ data: { taskId: task.id, recordId: record.id, contributorId: owner.id, value: 'another owner label' } }),
    ]);

    const wallet = await request(app)
      .post('/api/v1/blockchain/connect-wallet')
      .set(validator.headers)
      .send({ walletAddress: '22222222222222222222222222222222' });
    expect(wallet.status).toBe(200);
    expect(wallet.body.data.walletAddress).toBe('22222222222222222222222222222222');

    const unauthorizedPayout = await request(app)
      .post('/api/v1/payouts/trigger')
      .set(contributor.headers)
      .send({ userId: validator.id, payoutKind: 'validation' });
    expect(unauthorizedPayout.status).toBe(403);

    const selfValidation = await request(app)
      .post(`/api/v1/labels/${labels[3].id}/validate`)
      .set(owner.headers)
      .send({ isAccepted: false, reason: 'self test' });
    expect(selfValidation.status).toBe(403);

    const accept = await request(app)
      .post(`/api/v1/labels/${labels[0].id}/validate`)
      .set(validator.headers)
      .send({ isAccepted: true });
    expect(accept.status).toBe(200);
    const ownerAnnotationReview = await request(app)
      .post(`/api/v1/labels/${labels[1].id}/validate`)
      .set(validator.headers)
      .send({ isAccepted: true });
    expect(ownerAnnotationReview.status).toBe(200);
    const ownerQualityReview = await request(app)
      .post(`/api/v1/labels/${labels[2].id}/validate`)
      .set(owner.headers)
      .send({ isAccepted: false, reason: 'quality control' });
    expect(ownerQualityReview.status).toBe(200);
    const reject = await request(app)
      .post(`/api/v1/labels/${labels[3].id}/validate`)
      .set(validator.headers)
      .send({ isAccepted: false, reason: 'not acceptable' });
    expect(reject.status).toBe(200);

    const ownerReview = await prisma.validationReview.findUnique({ where: { labelId: labels[2].id } });
    expect(ownerReview).toMatchObject({ reviewerId: owner.id, decision: 'rejected', rewardEligible: false });
    const validatorReview = await prisma.validationReview.findUnique({ where: { labelId: labels[3].id } });
    expect(validatorReview).toMatchObject({ reviewerId: validator.id, decision: 'rejected', rewardEligible: true });
    expect((await prisma.task.findUnique({ where: { id: task.id } }))?.reviewsFinalizedAt).not.toBeNull();

    const calculated = await new PayoutService().calculatePayouts(dataset.id);
    expect(calculated.totalAmountLamports).toBe('101');
    expect(calculated.annotationPayouts).toBe(1);
    expect(calculated.validationPayouts).toBe(3);
    expect(calculated.payouts.filter((payout) => payout.kind === 'validation').map((payout) => payout.amountLamports).sort()).toEqual(['6', '7', '7']);
    expect(calculated.payouts.find((payout) => payout.kind === 'annotation')?.amountLamports).toBe('81');
    expect(await prisma.payout.count({ where: { datasetId: dataset.id, contributorId: owner.id } })).toBe(0);

    await new PayoutService().calculatePayouts(dataset.id);
    expect(await prisma.payout.count({ where: { datasetId: dataset.id } })).toBe(1);
    expect(await prisma.validationPayout.count({ where: { datasetId: dataset.id } })).toBe(3);

    const concurrent = await Promise.allSettled([
      new BlockchainService().createPayoutRequest({ adminUserId: admin.id, recipientId: validator.id, payoutKind: 'validation' }),
      new BlockchainService().createPayoutRequest({ adminUserId: admin.id, recipientId: validator.id, payoutKind: 'validation' }),
    ]);
    expect(concurrent.some((result) => result.status === 'fulfilled')).toBe(true);
    const payoutRequests = await prisma.payoutRequest.findMany({ where: { recipientId: validator.id, payoutKind: 'validation' } });
    expect(payoutRequests).toHaveLength(1);
    expect(await prisma.validationPayout.count({ where: { payoutRequestId: payoutRequests[0].id, status: 'processing' } })).toBe(3);

    await prisma.payoutRequest.update({ where: { id: payoutRequests[0].id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    await new BlockchainService().expireStalePayoutRequests();
    expect((await prisma.payoutRequest.findUnique({ where: { id: payoutRequests[0].id } }))?.status).toBe('expired');
    expect(await prisma.validationPayout.count({ where: { payoutRequestId: null, status: 'pending', validatorId: validator.id } })).toBe(3);

    const retry = await new BlockchainService().createPayoutRequest({ adminUserId: admin.id, recipientId: validator.id, payoutKind: 'validation' });
    mockSolanaState.signatures = [{ signature: 'mock-validator-payout-signature' }];
    const retryTransaction = await prisma.transaction.findUniqueOrThrow({ where: { id: retry.transactionId } });
    await prisma.transaction.update({
      where: { id: retry.transactionId },
      data: { amountLamports: (retryTransaction.amountLamports ?? 0n) + 1n },
    });
    const mismatched = await new BlockchainService().confirmTransferRequest(retry.transactionId);
    expect(mismatched.status).toBe('pending');
    expect(await prisma.validationPayout.count({ where: { payoutRequestId: (await prisma.payoutRequest.findUnique({ where: { transactionId: retry.transactionId } }))?.id, status: 'processing' } })).toBe(3);
    await prisma.transaction.update({ where: { id: retry.transactionId }, data: { amountLamports: retryTransaction.amountLamports } });
    const confirmed = await new BlockchainService().confirmTransferRequest(retry.transactionId);
    expect(confirmed.status).toBe('confirmed');
    expect(await prisma.validationPayout.count({ where: { payoutRequestId: (await prisma.payoutRequest.findUnique({ where: { transactionId: retry.transactionId } }))?.id, status: 'completed' } })).toBe(3);
  }, 60_000);

  it('requires fresh admin budget authorization before publishing a validator dataset', async () => {
    const dataset = await createDataset({ ownerId: owner.id, name: `validator-approval-${Date.now()}`, approvalStatus: 'pending' });
    await prisma.dataRecord.create({ data: { datasetId: dataset.id, recordNumber: 1, rawData: { text: 'approval' } } });
    await expect(new DatasetService().publishDataset(dataset.id, owner.id)).rejects.toMatchObject({ statusCode: 403 });
    const unauthorized = await request(app)
      .post(`/api/v1/datasets/${dataset.id}/approval`)
      .set(owner.headers)
      .send({ action: 'approve' });
    expect(unauthorized.status).toBe(403);
    const approval = await request(app)
      .post(`/api/v1/datasets/${dataset.id}/approval`)
      .set(admin.headers)
      .send({ action: 'approve', totalRewardSOL: '0.000000101', contributorRewardBps: 8000 });
    expect(approval.status).toBe(200);
    await prisma.dataset.update({ where: { id: dataset.id }, data: { totalRewardLamports: 100n } });
    await expect(new DatasetService().publishDataset(dataset.id, admin.id)).rejects.toMatchObject({ statusCode: 409 });
    const freshApproval = await request(app)
      .post(`/api/v1/datasets/${dataset.id}/approval`)
      .set(admin.headers)
      .send({ action: 'approve', totalRewardSOL: '0.0000001', contributorRewardBps: 8000 });
    expect(freshApproval.status).toBe(200);
    const published = await new DatasetService().publishDataset(dataset.id, admin.id);
    expect(published.tasksCreated).toBe(1);
  });

  it('does not change completed legacy annotation payout amounts during recalculation', async () => {
    const dataset = await createDataset({ ownerId: admin.id, name: `legacy-payout-${Date.now()}`, policy: 'legacy_contributor_only', budget: 1_000_000_000n, contributorPool: 1_000_000_000n, validatorPool: 0n });
    const record = await prisma.dataRecord.create({ data: { datasetId: dataset.id, recordNumber: 1, rawData: { text: 'legacy' } } });
    const task = await prisma.task.create({ data: { title: 'legacy', description: 'legacy', reward: 1, datasetId: dataset.id, recordId: record.id } });
    const label = await prisma.label.create({ data: { taskId: task.id, recordId: record.id, contributorId: contributor.id, value: 'accepted', isAccepted: true } });
    const existing = await prisma.payout.create({
      data: { amountSOL: 0.123456789, contributorId: contributor.id, datasetId: dataset.id, labelId: label.id, status: 'completed', txHash: 'historical-hash' },
    });
    await new PayoutService().calculatePayouts(dataset.id);
    const after = await prisma.payout.findUniqueOrThrow({ where: { id: existing.id } });
    expect(after.amountSOL).toBe(0.123456789);
    expect(after.txHash).toBe('historical-hash');
    expect(after.status).toBe('completed');
  });
});
