import { Request, Response } from 'express';
import { AppError, asyncHandler } from '../middlewares/errorHandler.js';
import { DatasetService } from '../services/dataset.service.js';
import { ApiResponse, DatasetFormat } from '../types/index.js';
import { sendZodValidationError } from '../middlewares/validation.js';
import {
  DatasetBudgetApprovalSchema,
  DatasetPublishSchema,
  DatasetUploadSchema,
} from '../lib/validations/schemas.js';
import { solToLamports } from '../lib/rewards.js';

export class DatasetController {
  private datasetService: DatasetService;

  constructor() {
    this.datasetService = new DatasetService();
  }

  /**
   * Get all datasets
   */
  getAllDatasets = asyncHandler(async (req: Request, res: Response) => {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;

    const result = await this.datasetService.getAllDatasets(page, limit, {
      id: req.userId!,
      role: req.user?.role ?? 'contributor',
    });

    const response: ApiResponse = {
      success: true,
      message: 'Datasets retrieved successfully',
      data: result,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(this.stringifyLamports(response));
  });

  /**
   * Upload a new dataset
   */
  uploadDataset = asyncHandler(async (req: Request, res: Response) => {
    const parsed = DatasetUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      sendZodValidationError(res, parsed.error);
      return;
    }

    if (!req.file) {
      throw new AppError('No file uploaded', 400);
    }

    const {
      name,
      description,
      labelType,
      labelOptions,
      labelSchema,
      totalRewardSOL,
      maxLabelsPerRecord,
      consensusThreshold,
      deadline,
    } = parsed.data;
    const dataset = await this.datasetService.uploadDataset(
      name,
      description ?? '',
      req.file,
      req.userId!,
      req.user!.role,
      {
        labelType,
        labelOptions,
        labelSchema,
        totalRewardSOL,
        totalRewardLamports: this.parseLamports(req.body.totalRewardSOL ?? totalRewardSOL),
        contributorRewardBps: parsed.data.contributorRewardBps,
        maxLabelsPerRecord,
        consensusThreshold,
        deadline: deadline ?? null,
      }
    );
    res.locals.keepUploadedFile = dataset.format !== DatasetFormat.IMAGE;

    const response: ApiResponse = {
      success: true,
      message: 'Dataset uploaded successfully',
      data: dataset,
      timestamp: new Date().toISOString(),
    };

    res.status(201).json(this.stringifyLamports(response));
  });

  private parseLamports(value: unknown): bigint {
    try {
      return solToLamports(typeof value === 'string' || typeof value === 'number' ? value : 0);
    } catch {
      throw new AppError('SOL budget must have at most 9 decimal places', 400);
    }
  }

  private stringifyLamports<T>(value: T): T {
    return JSON.parse(JSON.stringify(value, (_key, entry) => typeof entry === 'bigint' ? entry.toString() : entry)) as T;
  }

  approveBudget = asyncHandler(async (req: Request, res: Response) => {
    const parsed = DatasetBudgetApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      sendZodValidationError(res, parsed.error);
      return;
    }
    const { action, totalRewardSOL, contributorRewardBps } = parsed.data;
    const result = await this.datasetService.reviewDatasetBudget({
      datasetId: req.params.id,
      adminId: req.userId!,
      action,
      totalRewardSOL,
      totalRewardLamports: totalRewardSOL === undefined ? undefined : this.parseLamports(req.body.totalRewardSOL),
      contributorRewardBps,
    });
    const response: ApiResponse = {
      success: true,
      message: action === 'approve' ? 'Dataset budget approved' : 'Dataset rejected',
      data: result,
      timestamp: new Date().toISOString(),
    };
    res.status(200).json(this.stringifyLamports(response));
  });

  /**
   * Publish dataset into tasks
   */
  publishDataset = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const parsed = DatasetPublishSchema.safeParse(req.body);
    if (!parsed.success) {
      sendZodValidationError(res, parsed.error);
      return;
    }

    const result = await this.datasetService.publishDataset(id, req.userId!);

    const response: ApiResponse = {
      success: true,
      message: 'Dataset published successfully',
      data: result,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(this.stringifyLamports(response));
  });

  /**
   * Get dataset by ID
   */
  getDatasetById = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const dataset = await this.datasetService.getDatasetById(id);

    const response: ApiResponse = {
      success: true,
      message: 'Dataset retrieved successfully',
      data: dataset,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(this.stringifyLamports(response));
  });

  /**
   * Delete dataset
   */
  deleteDataset = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    await this.datasetService.deleteDataset(id);

    const response: ApiResponse = {
      success: true,
      message: 'Dataset deleted successfully',
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(response);
  });
}
