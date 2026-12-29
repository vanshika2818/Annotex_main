import { encodeURL, findReference, validateTransfer } from '@solana/pay';
import BigNumber from 'bignumber.js';
import QRCode from 'qrcode';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { createHash, randomUUID } from 'node:crypto';
import { config } from '../config/index.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { AppError } from '../middlewares/errorHandler.js';
import { TransactionStatus } from '../types/index.js';
import { LAMPORTS_PER_SOL, lamportsToSol, solToLamports } from '../lib/rewards.js';

export class BlockchainService {
  private connection: Connection;

  constructor() {
    this.connection = new Connection(config.blockchain.solanaRpcUrl, 'confirmed');
  }

  private toPublicKey(address: string, fieldLabel: string): PublicKey {
    try {
      return new PublicKey(address);
    } catch {
      throw new AppError(`${fieldLabel} is not a valid Solana address`, 400);
    }
  }

  private async buildQrCode(url: string) {
    return QRCode.toDataURL(url, {
      width: 256,
      margin: 2,
      color: {
        dark: '#000000',
        light: '#ffffff',
      },
    });
  }

  private assertDevnet(): void {
    const rpc = config.blockchain.solanaRpcUrl.toLowerCase();
    if (config.blockchain.network.toLowerCase() !== 'devnet') {
      throw new AppError('Payout requests are restricted to Solana Devnet', 403);
    }
    if (process.env.NODE_ENV !== 'test' && !rpc.includes('devnet')) {
      throw new AppError('Configured Solana RPC must target Devnet', 503);
    }
  }

  private async payoutRequestResponse(request: {
    id: string;
    transactionId: string;
    walletAddress: string;
    amountLamports: bigint;
    payoutKind: string;
    reference: string;
    transaction: { metadata: unknown };
  }) {
    const metadata = request.transaction.metadata as Record<string, unknown> | null;
    const paymentUrl = metadata?.paymentUrl;
    if (typeof paymentUrl !== 'string') throw new AppError('Payout request has no payment URL', 409);
    return {
      transactionId: request.transactionId,
      paymentUrl,
      qrCode: await this.buildQrCode(paymentUrl),
      reference: request.reference,
      recipient: request.walletAddress,
      amountSOL: lamportsToSol(request.amountLamports),
      payoutKind: request.payoutKind,
      network: 'devnet',
    };
  }

  private async getProjectRecipientAddress(datasetId: string) {
    const dataset = await prisma.dataset.findUnique({ where: { id: datasetId } });

    if (!dataset) {
      throw new AppError('Dataset not found', 404);
    }

    const schemaObject =
      dataset.schema && typeof dataset.schema === 'object' && !Array.isArray(dataset.schema)
        ? (dataset.schema as Record<string, unknown>)
        : {};

    const projectWallet =
      (typeof schemaObject.projectWalletAddress === 'string' && schemaObject.projectWalletAddress) ||
      config.blockchain.projectTreasuryWallet;

    if (!projectWallet) {
      throw new AppError('Project treasury wallet is not configured', 500);
    }

    return {
      dataset,
      projectWallet,
    };
  }

  async createProjectFundingRequest(params: {
    adminUserId: string;
    datasetId: string;
    amountSOL: number;
    label?: string;
    message?: string;
    memo?: string;
  }) {
    this.assertDevnet();
    const { dataset, projectWallet } = await this.getProjectRecipientAddress(params.datasetId);
    const recipient = this.toPublicKey(projectWallet, 'Project wallet');
    const reference = Keypair.generate().publicKey;
    const amount = new BigNumber(params.amountSOL);

    const url = encodeURL({
      recipient,
      amount: amount as any,
      reference,
      label: params.label ?? `Annotex - ${dataset.name}`,
      message: params.message ?? `Fund dataset ${dataset.name}`,
      memo: params.memo ?? `fund:${dataset.id}`,
    });

    const paymentUrl = url.toString();
    const qrCode = await this.buildQrCode(paymentUrl);

    const transaction = await prisma.transaction.create({
      data: {
        userId: params.adminUserId,
        amount: params.amountSOL,
        status: TransactionStatus.PENDING,
        toAddress: projectWallet,
        description: `Project funding request for dataset ${dataset.name}`,
        metadata: {
          type: 'project_funding',
          datasetId: dataset.id,
          reference: reference.toBase58(),
          paymentUrl,
          network: 'solana-devnet',
        },
      },
    });

    return {
      transactionId: transaction.id,
      paymentUrl,
      qrCode,
      reference: reference.toBase58(),
      recipient: projectWallet,
      amountSOL: params.amountSOL,
      network: 'devnet',
    };
  }

  async createPayoutRequest(params: {
    adminUserId: string;
    recipientId: string;
    payoutKind: 'annotation' | 'validation';
    datasetId?: string;
    label?: string;
    message?: string;
  }) {
    this.assertDevnet();
    await this.expireStalePayoutRequests();
    const recipientUser = await prisma.user.findUnique({ where: { id: params.recipientId } });

    if (!recipientUser) {
      throw new AppError('Payout recipient not found', 404);
    }
    if (params.payoutKind === 'validation' && recipientUser.role !== 'validator') {
      throw new AppError('Validation payouts can only be sent to validator accounts', 400);
    }
    const recipientWalletAddress = recipientUser.walletAddress;
    if (!recipientWalletAddress) throw new AppError('Payout recipient has not connected a Solana wallet', 400);

    const activeRequest = await prisma.payoutRequest.findFirst({
      where: {
        recipientId: params.recipientId,
        payoutKind: params.payoutKind,
        status: 'processing',
        expiresAt: { gt: new Date() },
      },
      include: { transaction: true },
      orderBy: { createdAt: 'desc' },
    });
    if (activeRequest) return this.payoutRequestResponse(activeRequest);

    const annotationPayouts = params.payoutKind === 'annotation'
      ? await prisma.payout.findMany({
          where: {
            contributorId: params.recipientId,
            status: 'pending',
            payoutRequestId: null,
            ...(params.datasetId ? { datasetId: params.datasetId } : {}),
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    const validationPayouts = params.payoutKind === 'validation'
      ? await prisma.validationPayout.findMany({
          where: {
            validatorId: params.recipientId,
            status: 'pending',
            payoutRequestId: null,
            ...(params.datasetId ? { datasetId: params.datasetId } : {}),
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];
    const payoutIds = [...annotationPayouts, ...validationPayouts].map((payout) => payout.id);
    if (payoutIds.length === 0) {
      throw new AppError(`No pending ${params.payoutKind} earnings found`, 400);
    }

    const totalAmountLamports = [...annotationPayouts, ...validationPayouts].reduce(
      (sum, payout) => sum + ('amountLamports' in payout && payout.amountLamports !== null
        ? payout.amountLamports
        : solToLamports(payout.amountSOL.toFixed(9))),
      0n
    );
    const totalAmountSOL = lamportsToSol(totalAmountLamports);
    const recipient = this.toPublicKey(recipientWalletAddress, 'Recipient wallet');
    const reference = Keypair.generate().publicKey;
    const idempotencySeed = `${params.recipientId}:${params.payoutKind}:${payoutIds.sort().join(',')}`;
    const priorRequests = await prisma.payoutRequest.count({
      where: { recipientId: params.recipientId, payoutKind: params.payoutKind },
    });
    const idempotencyKey = createHash('sha256').update(`${idempotencySeed}:${priorRequests}`).digest('hex');

    const existingRequest = await prisma.payoutRequest.findUnique({
      where: { idempotencyKey },
      include: { transaction: true },
    });
    if (existingRequest && existingRequest.status === 'processing') {
      return this.payoutRequestResponse(existingRequest);
    }

    const url = encodeURL({
      recipient,
      amount: new BigNumber(totalAmountLamports.toString()).dividedBy(new BigNumber(LAMPORTS_PER_SOL.toString())) as any,
      reference,
      label: params.label ?? `Annotex ${params.payoutKind === 'validation' ? 'Validator' : 'Contributor'} Payout`,
      message: params.message ?? `Payout for ${recipientUser.firstName} ${recipientUser.lastName}`,
      memo: `payout:${params.payoutKind}:${recipientUser.id}`,
    });

    const paymentUrl = url.toString();
    const qrCode = await this.buildQrCode(paymentUrl);

    const requestId = randomUUID();
    const transaction = await prisma.$transaction(async (tx) => {
      const userPayoutsClaimed = params.payoutKind === 'annotation'
        ? await tx.payout.updateMany({
            where: { id: { in: payoutIds }, status: 'pending', payoutRequestId: null },
            data: { status: 'processing' },
          })
        : await tx.validationPayout.updateMany({
            where: { id: { in: payoutIds }, status: 'pending', payoutRequestId: null },
            data: { status: 'processing' },
          });
      if (userPayoutsClaimed.count !== payoutIds.length) {
        throw new AppError('Some payout rows were claimed by another request; retry after refreshing', 409);
      }

      const payment = await tx.transaction.create({
        data: {
          userId: params.recipientId,
          amount: totalAmountSOL,
          amountLamports: totalAmountLamports,
          status: TransactionStatus.PENDING,
          toAddress: recipientWalletAddress,
          fromAddress: config.blockchain.projectTreasuryWallet || undefined,
          description: `${params.payoutKind} payout request (${payoutIds.length} rewards)`,
          metadata: {
            type: 'reward_payout_request',
            payoutKind: params.payoutKind,
            payoutIds,
            payoutRequestId: requestId,
            recipientId: params.recipientId,
            reference: reference.toBase58(),
            paymentUrl,
            network: 'devnet',
            createdBy: params.adminUserId,
          },
        },
      });

      await tx.payoutRequest.create({
        data: {
          id: requestId,
          transactionId: payment.id,
          recipientId: params.recipientId,
          createdById: params.adminUserId,
          walletAddress: recipientWalletAddress,
          amountLamports: totalAmountLamports,
          payoutKind: params.payoutKind,
          reference: reference.toBase58(),
          network: 'devnet',
          idempotencyKey,
          expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        },
      });

      const linkedPayouts = params.payoutKind === 'annotation'
        ? await tx.payout.updateMany({
            where: { id: { in: payoutIds }, status: 'processing', payoutRequestId: null },
            data: { payoutRequestId: requestId },
          })
        : await tx.validationPayout.updateMany({
            where: { id: { in: payoutIds }, status: 'processing', payoutRequestId: null },
            data: { payoutRequestId: requestId },
          });
      if (linkedPayouts.count !== payoutIds.length) {
        throw new AppError('Payout rows could not be linked to their payment request', 409);
      }
      return payment;
    });

    return {
      transactionId: transaction.id,
      paymentUrl,
      qrCode,
      reference: reference.toBase58(),
      recipient: recipientWalletAddress,
      amountSOL: totalAmountSOL,
      payoutCount: payoutIds.length,
      payoutKind: params.payoutKind,
      network: 'devnet',
    };
  }

  async createContributorPayoutRequest(params: {
    adminUserId: string;
    contributorId: string;
    datasetId?: string;
    label?: string;
    message?: string;
  }) {
    return this.createPayoutRequest({
      adminUserId: params.adminUserId,
      recipientId: params.contributorId,
      payoutKind: 'annotation',
      datasetId: params.datasetId,
      label: params.label,
      message: params.message,
    });
  }

  private async verifyTransfer(transaction: {
    toAddress: string;
    amount: number;
    amountLamports?: bigint | null;
  }, referenceText: string) {
    this.assertDevnet();
    const recipient = this.toPublicKey(transaction.toAddress, 'Recipient wallet');
    const reference = this.toPublicKey(referenceText, 'Reference');
    const signatureInfo = await findReference(this.connection, reference, { finality: 'confirmed' });
    await validateTransfer(
      this.connection,
      signatureInfo.signature,
      {
        recipient,
        amount: new BigNumber((transaction.amountLamports ?? solToLamports(transaction.amount.toFixed(9))).toString())
          .dividedBy(new BigNumber(LAMPORTS_PER_SOL.toString())) as any,
        reference,
      },
      { commitment: 'confirmed' }
    );
    return signatureInfo.signature;
  }

  private async settlePayoutRequest(requestId: string, signature: string) {
    return prisma.$transaction(async (tx) => {
      const request = await tx.payoutRequest.findUnique({ where: { id: requestId } });
      if (!request) throw new AppError('Payout request not found', 404);
      if (request.status === 'completed') {
        return tx.transaction.findUniqueOrThrow({ where: { id: request.transactionId } });
      }
      if (request.status !== 'processing') throw new AppError('Payout request is not processing', 409);

      const updated = await tx.payoutRequest.updateMany({
        where: { id: request.id, status: 'processing' },
        data: { status: 'completed', settledAt: new Date() },
      });
      if (updated.count !== 1) throw new AppError('Payout request was settled concurrently', 409);
      await tx.transaction.update({
        where: { id: request.transactionId },
        data: { status: TransactionStatus.COMPLETED, transactionHash: signature, completedAt: new Date() },
      });
      await tx.payout.updateMany({
        where: { payoutRequestId: request.id, status: 'processing' },
        data: { status: 'completed', txHash: signature, processedAt: new Date() },
      });
      await tx.validationPayout.updateMany({
        where: { payoutRequestId: request.id, status: 'processing' },
        data: { status: 'completed', txHash: signature, processedAt: new Date() },
      });
      return tx.transaction.findUniqueOrThrow({ where: { id: request.transactionId } });
    }, { isolationLevel: 'Serializable' });
  }

  async expireStalePayoutRequests() {
    const expired = await prisma.payoutRequest.findMany({
      where: { status: 'processing', expiresAt: { lte: new Date() } },
    });
    for (const request of expired) {
      try {
        const reference = this.toPublicKey(request.reference, 'Reference');
        const signatures = await this.connection.getSignaturesForAddress(reference, { limit: 10 }, 'confirmed');
        if (signatures.length > 0) {
          const transaction = await prisma.transaction.findUnique({ where: { id: request.transactionId } });
          if (!transaction || request.network !== 'devnet' || request.amountLamports !== (transaction.amountLamports ?? solToLamports(transaction.amount.toFixed(9)))) {
            await prisma.payoutRequest.updateMany({
              where: { id: request.id, status: 'processing' },
              data: { status: 'review_required' },
            });
            continue;
          }
          const signature = await this.verifyTransfer(transaction, request.reference);
          await this.settlePayoutRequest(request.id, signature);
          continue;
        }

        await prisma.$transaction(async (tx) => {
          const released = await tx.payoutRequest.updateMany({
            where: { id: request.id, status: 'processing' },
            data: { status: 'expired' },
          });
          if (released.count !== 1) return;
          await tx.payout.updateMany({
            where: { payoutRequestId: request.id, status: 'processing' },
            data: { status: 'pending', payoutRequestId: null },
          });
          await tx.validationPayout.updateMany({
            where: { payoutRequestId: request.id, status: 'processing' },
            data: { status: 'pending', payoutRequestId: null },
          });
          await tx.transaction.update({
            where: { id: request.transactionId },
            data: { status: TransactionStatus.FAILED, errorMessage: 'Expired with no on-chain payment found' },
          });
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        // RPC failures and found-but-invalid payments keep claims locked for review.
        logger.warn(`Could not safely expire payout request ${request.id}`, error);
      }
    }
  }

  async confirmTransferRequest(transactionId: string) {
    const transaction = await prisma.transaction.findUnique({ where: { id: transactionId } });
    if (!transaction) throw new AppError('Transaction not found', 404);

    const metadata = transaction.metadata && typeof transaction.metadata === 'object' && !Array.isArray(transaction.metadata)
      ? transaction.metadata as Record<string, unknown>
      : null;
    if (!metadata || typeof metadata.reference !== 'string') {
      throw new AppError('Transaction does not include a Solana Pay reference', 400);
    }

    try {
      if (metadata.type === 'reward_payout_request') {
        const request = await prisma.payoutRequest.findUnique({ where: { transactionId } });
        if (!request || request.network !== 'devnet' || config.blockchain.network.toLowerCase() !== request.network) {
          throw new AppError('Payout request network does not match the configured Devnet', 409);
        }
        if (
          request.reference !== metadata.reference ||
          request.walletAddress !== transaction.toAddress ||
          request.amountLamports !== (transaction.amountLamports ?? solToLamports(transaction.amount.toFixed(9)))
        ) throw new AppError('Payout request does not match its recorded transfer', 409);
        const signature = await this.verifyTransfer(transaction, request.reference);
        const completed = await this.settlePayoutRequest(request.id, signature);
        return { status: 'confirmed', transaction: completed, signature };
      }

      const signature = await this.verifyTransfer(transaction, metadata.reference);
      const completed = await prisma.transaction.update({
        where: { id: transaction.id },
        data: {
          status: TransactionStatus.COMPLETED,
          transactionHash: signature,
          completedAt: new Date(),
          errorMessage: null,
        },
      });
      if (metadata.type === 'contributor_payout' && Array.isArray(metadata.payoutIds)) {
        const payoutIds = metadata.payoutIds.filter((item): item is string => typeof item === 'string');
        await prisma.payout.updateMany({
          where: { id: { in: payoutIds }, status: { in: ['pending', 'processing'] } },
          data: { status: 'completed', txHash: signature, processedAt: new Date() },
        });
      }
      return { status: 'confirmed', transaction: completed, signature };
    } catch (error) {
      logger.info(`Transfer not confirmed yet for transaction ${transactionId}`);
      return { status: 'pending', transaction };
    }
  }

  /**
   * Connect wallet address to user account
   */
  async connectWallet(userId: string, walletAddress: string) {
    this.toPublicKey(walletAddress, 'Wallet address');

    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user) {
      throw new AppError('User not found', 404);
    }

    // Check if wallet is already connected to another account
    const existingUser = await prisma.user.findUnique({
      where: { walletAddress },
    });

    if (existingUser && existingUser.id !== userId) {
      throw new AppError('Wallet is already connected to another account', 409);
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: { walletAddress },
    });

    logger.info(`Wallet ${walletAddress} connected to user ${userId}`);

    return { walletAddress: updatedUser.walletAddress };
  }

  /**
   * Process payout to user
   *
   * Backward-compatible endpoint used by old callers.
   * Internally creates a Solana Pay payout request transaction.
   */
  async processPayout(userId: string, amount: number) {
    this.assertDevnet();
    const contributor = await prisma.user.findUnique({ where: { id: userId } });
    if (!contributor || !contributor.walletAddress) {
      throw new AppError('Contributor wallet not connected', 400);
    }

    const reference = Keypair.generate().publicKey;
    const url = encodeURL({
      recipient: this.toPublicKey(contributor.walletAddress, 'Contributor wallet'),
      amount: new BigNumber(amount) as any,
      reference,
      label: 'Annotex Contributor Payout',
      message: `Manual payout for ${contributor.firstName} ${contributor.lastName}`,
      memo: `manual-payout:${contributor.id}`,
    });

    const transaction = await prisma.transaction.create({
      data: {
        userId,
        amount,
        toAddress: contributor.walletAddress,
        fromAddress: config.blockchain.projectTreasuryWallet || undefined,
        description: 'Manual contributor payout request',
        status: TransactionStatus.PENDING,
        metadata: {
          type: 'manual_contributor_payout',
          reference: reference.toBase58(),
          paymentUrl: url.toString(),
          network: 'solana-devnet',
        },
      },
    });

    return transaction;
  }

  /**
   * Get transaction history for user
   */
  async getTransactions(
    userId: string,
    page: number = 1,
    limit: number = 10,
    includeAll: boolean = false
  ) {
    const skip = (page - 1) * limit;
    const where = includeAll ? undefined : { userId };

    const [transactions, total] = await Promise.all([
      prisma.transaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.transaction.count({ where }),
    ]);

    return {
      transactions,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Get transaction by ID
   */
  async getTransactionById(transactionId: string) {
    const transaction = await prisma.transaction.findUnique({
      where: { id: transactionId },
      include: {
        user: true,
      },
    });

    if (!transaction) {
      throw new AppError('Transaction not found', 404);
    }

    return transaction;
  }

  /**
   * Verify transaction on blockchain
   */
  async verifyTransaction(transactionHash: string) {
    try {
      const receipt = await this.connection.getSignatureStatus(transactionHash, {
        searchTransactionHistory: true,
      });
      const status = receipt.value?.confirmationStatus;

      return {
        verified: Boolean(receipt.value),
        status: status === 'processed' || status === 'confirmed' || status === 'finalized' ? 'success' : 'failed',
        confirmationStatus: status,
      };
    } catch (error) {
      logger.error('Transaction verification failed:', error);
      throw new AppError('Failed to verify transaction', 500);
    }
  }
}
