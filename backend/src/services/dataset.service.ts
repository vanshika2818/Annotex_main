import { execFileSync } from 'child_process';
import { parse } from 'csv-parse/sync';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { config } from '../config/index.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { AppError } from '../middlewares/errorHandler.js';
import { DatasetFormat } from '../types/index.js';
import { deleteCloudinaryImages, uploadDatasetImage } from './cloudinary.service.js';
import { lamportsToSol, solToLamports, splitRewardPools } from '../lib/rewards.js';

/**
 * Reject archives that expand to more than `limit` bytes.
 *
 * The upload cap limits the size of the .zip, not what comes out of it: a 10MB
 * archive of zeroes expands to gigabytes and fills the disk, which on a small
 * instance takes Postgres down with it. Check the listing before extracting.
 */
export function assertArchiveWithinLimit(filePath: string, limit: number): void {
  let listing: string;
  try {
    listing = execFileSync('unzip', ['-l', filePath], {
      encoding: 'utf-8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    throw new AppError('Could not read archive contents', 400);
  }

  // Entry rows carry a length, a date and a time. The trailing summary row has
  // a length but no date, so matching on all three avoids double counting it.
  const entryPattern = /^\s*(\d+)\s+\d[\d-]*\s+\d[\d:]*\s+\S/;
  let total = 0;
  let entries = 0;

  for (const line of listing.split('\n')) {
    const match = entryPattern.exec(line);
    if (match) {
      total += Number(match[1]);
      entries += 1;
    }
  }

  if (entries === 0) {
    throw new AppError('Archive does not list any readable entries', 400);
  }

  if (total > limit) {
    const mb = (bytes: number): number => Math.round(bytes / (1024 * 1024));
    throw new AppError(
      `Archive expands to about ${mb(total)}MB, over the ${mb(limit)}MB limit`,
      400
    );
  }
}

export class DatasetService {
  private getUploadRoot(): string {
    return path.resolve(config.upload.uploadPath);
  }

  private toRelativeUploadPath(targetPath: string): string {
    return path.relative(this.getUploadRoot(), targetPath).split(path.sep).join('/');
  }

  private parseStructuredFile(filePath: string, format: DatasetFormat): Array<Record<string, unknown>> {
    if (format === DatasetFormat.CSV) {
      const fileContent = fs.readFileSync(filePath, 'utf-8');
      return parse(fileContent, { columns: true, skip_empty_lines: true }) as Array<Record<string, unknown>>;
    }

    if (format === DatasetFormat.JSON) {
      const fileContent = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(fileContent) as unknown;
      if (!Array.isArray(parsed)) {
        throw new AppError('JSON dataset must be an array of records', 400);
      }
      return parsed as Array<Record<string, unknown>>;
    }

    return [{ filePath }];
  }

  private isImageFile(filePath: string): boolean {
    return ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg'].includes(path.extname(filePath).toLowerCase());
  }

  private findFilesRecursively(directory: string): string[] {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    return entries.flatMap((entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return this.findFilesRecursively(entryPath);
      }

      return [entryPath];
    });
  }

  private findManifestFile(directory: string): string | null {
    const preferredNames = ['manifest.csv', 'manifest.json', 'dataset.csv', 'dataset.json', 'records.csv', 'records.json'];
    const files = this.findFilesRecursively(directory);
    const preferred = files.find((file) => preferredNames.includes(path.basename(file).toLowerCase()));
    if (preferred) {
      return preferred;
    }

    return files.find((file) => ['.csv', '.json'].includes(path.extname(file).toLowerCase())) ?? null;
  }

  private parseImageRecord(record: Record<string, unknown>, baseDirectory: string): Record<string, unknown> {
    const normalizedRecord = { ...record };
    const candidateKeys = ['imagePath', 'image_path', 'filePath', 'file_path', 'image', 'path', 'filename', 'fileName'];

    for (const key of candidateKeys) {
      const value = normalizedRecord[key];
      if (typeof value === 'string' && value.trim()) {
        if (/^https?:\/\//i.test(value)) {
          normalizedRecord.imagePath = value;
          normalizedRecord.filePath = value;
          normalizedRecord.imageUrl = value;
          break;
        }
        const resolvedPath = path.isAbsolute(value) ? value : path.resolve(baseDirectory, value);
        const relativePath = this.toRelativeUploadPath(resolvedPath);
        normalizedRecord.imagePath = relativePath;
        normalizedRecord.filePath = relativePath;
        normalizedRecord.fileName = path.basename(resolvedPath);
        break;
      }
    }

    return normalizedRecord;
  }

  private parseImageDataset(filePath: string, originalName: string): { records: Array<Record<string, unknown>>; storagePath: string } {
    const ext = path.extname(filePath).toLowerCase();

    if (ext === '.zip') {
      const bundleName = `${path.basename(originalName, ext)}-${Date.now()}-${Math.round(Math.random() * 1E9)}`;
      assertArchiveWithinLimit(filePath, config.upload.maxExtractedSize);

      const extractDir = fs.mkdtempSync(path.join(this.getUploadRoot(), `${bundleName}-`));
      try {
        const archiveEntries = execFileSync('unzip', ['-Z1', filePath], {
          encoding: 'utf-8',
          maxBuffer: 16 * 1024 * 1024,
        }).split(/\r?\n/);
        if (archiveEntries.some((entry) => path.isAbsolute(entry) || entry.split(/[\\/]/).includes('..'))) {
          throw new AppError('Image archive contains an unsafe file path', 400);
        }

        execFileSync('unzip', ['-oq', filePath, '-d', extractDir], { stdio: 'ignore' });

        const manifestFile = this.findManifestFile(extractDir);
        if (manifestFile) {
          const manifestFormat = path.extname(manifestFile).toLowerCase() === '.json' ? DatasetFormat.JSON : DatasetFormat.CSV;
          const manifestRecords = this.parseStructuredFile(manifestFile, manifestFormat);

          return {
            storagePath: extractDir,
            records: manifestRecords.map((record) => this.parseImageRecord(record, path.dirname(manifestFile))),
          };
        }

        const imageFiles = this.findFilesRecursively(extractDir).filter((entry) => this.isImageFile(entry));
        if (imageFiles.length === 0) {
          throw new AppError('Image archive does not contain any supported image files', 400);
        }

        return {
          storagePath: extractDir,
          records: imageFiles.map((imagePath, index) => ({
            record_id: index + 1,
            imagePath: this.toRelativeUploadPath(imagePath),
            fileName: path.basename(imagePath),
          })),
        };
      } catch (error) {
        fs.rmSync(extractDir, { recursive: true, force: true });
        if (error instanceof AppError) throw error;
        throw new AppError('Could not safely extract image archive', 400);
      }
    }

    if (!this.isImageFile(filePath)) {
      throw new AppError('Unsupported image file format', 400);
    }

    return {
      storagePath: filePath,
      records: [{
        record_id: 1,
        imagePath: this.toRelativeUploadPath(filePath),
        fileName: path.basename(filePath),
      }],
    };
  }

  /**
   * Get all datasets with pagination
   */
  async getAllDatasets(page: number = 1, limit: number = 10, user?: { id: string; role: string }) {
    const skip = (page - 1) * limit;
    const where = user && user.role !== 'admin' ? { createdById: user.id } : undefined;

    const [datasets, total] = await Promise.all([
      prisma.dataset.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          createdBy: true,
          _count: { select: { tasks: true } },
        },
      }),
      prisma.dataset.count({ where }),
    ]);

    return {
      datasets,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Upload a new dataset
   */
  async uploadDataset(
    name: string,
    description: string,
    file: Express.Multer.File,
    createdById: string,
    createdByRole: string,
    options?: {
      labelType?: string;
      labelOptions?: unknown;
      labelSchema?: unknown;
      totalRewardSOL?: number;
      totalRewardLamports?: bigint;
      contributorRewardBps?: number;
      maxLabelsPerRecord?: number;
      consensusThreshold?: number;
      deadline?: Date | null;
    }
  ) {
    // Determine format from file extension
    const ext = path.extname(file.originalname).toLowerCase();
    let format: DatasetFormat;

    if (ext === '.csv') {
      format = DatasetFormat.CSV;
    } else if (ext === '.json') {
      format = DatasetFormat.JSON;
    } else if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.zip'].includes(ext)) {
      format = DatasetFormat.IMAGE;
    } else {
      throw new AppError('Unsupported file format', 400);
    }

    let records: Array<Record<string, unknown>> = [];
    let schema: string[] | null = null;
    let storagePath = file.path;
    let uploadPersisted = false;
    const cloudinaryPublicIds: string[] = [];
    const temporaryPaths = new Set([file.path]);

    try {
      try {
        if (format === DatasetFormat.IMAGE) {
          const imageDataset = this.parseImageDataset(file.path, file.originalname);
          records = imageDataset.records;
          storagePath = imageDataset.storagePath;
          if (storagePath !== file.path) temporaryPaths.add(storagePath);
        } else {
          records = this.parseStructuredFile(file.path, format);
        }
      } catch (error) {
        logger.error('Error parsing dataset file:', error);
        if (error instanceof AppError) throw error;
        throw new AppError('Invalid file format or corrupted file', 400);
      }

      if (records.length === 0) {
        throw new AppError('Dataset is empty', 400);
      }

      const datasetId = randomUUID();
      if (format === DatasetFormat.IMAGE) {
        const uploadRoot = this.getUploadRoot();
        const uploadedByPath = new Map<string, { publicId: string; url: string }>();

        const cloudinaryRecords: Array<Record<string, unknown>> = [];
        for (const record of records) {
          const sourcePath = record.imagePath ?? record.image_path ?? record.filePath ?? record.file_path;
          if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
            throw new AppError('Image record does not contain an image path', 400);
          }

          if (/^https?:\/\//i.test(sourcePath)) {
            throw new AppError('Image records must reference files included in the uploaded dataset', 400);
          }

          const localPath = path.resolve(uploadRoot, sourcePath);
          if (localPath !== uploadRoot && !localPath.startsWith(`${uploadRoot}${path.sep}`)) {
            throw new AppError('Image record contains an unsafe file path', 400);
          }
          if (!fs.existsSync(localPath) || !fs.statSync(localPath).isFile() || !this.isImageFile(localPath)) {
            throw new AppError('Image referenced by dataset could not be found', 400);
          }
          const realLocalPath = fs.realpathSync(localPath);
          const realUploadRoot = fs.realpathSync(uploadRoot);
          if (!realLocalPath.startsWith(`${realUploadRoot}${path.sep}`)) {
            throw new AppError('Image record contains an unsafe file path', 400);
          }

          let asset = uploadedByPath.get(localPath);
          if (!asset) {
            try {
              asset = await uploadDatasetImage(localPath, datasetId);
            } catch (error) {
              logger.error('Cloudinary image upload failed');
              if (error instanceof AppError) throw error;
              throw new AppError('Could not store dataset image in Cloudinary', 502);
            }
            uploadedByPath.set(localPath, asset);
            cloudinaryPublicIds.push(asset.publicId);
          }

          cloudinaryRecords.push({
            ...record,
            cloudinaryPublicId: asset.publicId,
            imageUrl: asset.url,
            imagePath: asset.url,
            filePath: asset.url,
          });
        }
        records = cloudinaryRecords;
        storagePath = `cloudinary://datasets/${datasetId}`;
      }

      schema = Object.keys(records[0]);
      const totalRecords = records.length;
      const totalRewardSOL = options?.totalRewardSOL ?? 0;
      const totalRewardLamports = options?.totalRewardLamports ?? solToLamports(totalRewardSOL);
      const contributorRewardBps = options?.contributorRewardBps ?? 8_000;
      const pools = splitRewardPools(totalRewardLamports, contributorRewardBps);
      const rewardPerRecord = lamportsToSol(pools.contributorLamports / BigInt(totalRecords));
      const isAdminCreated = createdByRole === 'admin';

      const dataset = await prisma.$transaction(async (tx) => {
        const createdDataset = await tx.dataset.create({
          data: {
            id: datasetId,
            name,
            description,
            format,
            filePath: storagePath,
            totalRecords,
            schema: schema ?? undefined,
            labelType: options?.labelType ?? 'text',
            labelOptions: options?.labelOptions as any,
            labelSchema: options?.labelSchema as any,
            totalRewardSOL,
            rewardPerRecord,
            rewardPolicyVersion: 'split_80_20_v1',
            contributorRewardBps,
            totalRewardLamports,
            contributorPoolLamports: pools.contributorLamports,
            validatorPoolLamports: pools.validatorLamports,
            approvalStatus: isAdminCreated ? 'approved' : 'pending',
            budgetAuthorizedLamports: isAdminCreated ? totalRewardLamports : null,
            budgetAuthorizedContributorLamports: isAdminCreated ? pools.contributorLamports : null,
            budgetAuthorizedValidatorLamports: isAdminCreated ? pools.validatorLamports : null,
            budgetAuthorizedById: isAdminCreated ? createdById : null,
            budgetAuthorizedAt: isAdminCreated ? new Date() : null,
            maxLabelsPerRecord: options?.maxLabelsPerRecord ?? 3,
            consensusThreshold: options?.consensusThreshold ?? 0.67,
            deadline: options?.deadline ?? null,
            createdById,
          },
        });

        await tx.dataRecord.createMany({
          data: records.map((record, index) => ({
            datasetId: createdDataset.id,
            recordNumber: index + 1,
            rawData: record as any,
          })),
        });

        return tx.dataset.findUniqueOrThrow({
          where: { id: createdDataset.id },
          include: {
            createdBy: true,
            records: {
              select: { id: true, recordNumber: true },
              orderBy: { recordNumber: 'asc' },
              take: 5,
            },
          },
        });
      });

      logger.info(`Dataset uploaded: ${dataset.id} by user ${createdById}`);
      uploadPersisted = true;
      return dataset;
    } catch (error) {
      if (cloudinaryPublicIds.length > 0) {
        try {
          await deleteCloudinaryImages(cloudinaryPublicIds);
        } catch {
          logger.error('Failed to clean up Cloudinary assets after dataset upload failure');
        }
      }
      throw error;
    } finally {
      for (const temporaryPath of format === DatasetFormat.IMAGE || !uploadPersisted ? temporaryPaths : []) {
        if (temporaryPath.startsWith('cloudinary://')) continue;
        const resolvedPath = path.resolve(temporaryPath);
        if (resolvedPath === path.resolve(file.path) || resolvedPath.startsWith(`${this.getUploadRoot()}${path.sep}`)) {
          fs.rmSync(resolvedPath, { recursive: true, force: true });
        }
      }
    }
  }

  /**
   * Get dataset by ID
   */
  async getDatasetById(datasetId: string) {
    const dataset = await prisma.dataset.findUnique({
      where: { id: datasetId },
      include: {
        createdBy: true,
        tasks: true,
        records: {
          orderBy: { recordNumber: 'asc' },
          take: 20,
        },
      },
    });

    if (!dataset) {
      throw new AppError('Dataset not found', 404);
    }

    return dataset;
  }

  /**
   * Delete dataset
   */
  async deleteDataset(datasetId: string) {
    const dataset = await prisma.dataset.findUnique({
      where: { id: datasetId },
      include: { records: { select: { rawData: true } } },
    });

    if (!dataset) {
      throw new AppError('Dataset not found', 404);
    }

    // Remove legacy local files when present; Cloudinary assets are removed below.
    try {
      const localPath = path.resolve(dataset.filePath);
      if (!dataset.filePath.startsWith('cloudinary://') && fs.existsSync(localPath)) {
        const fileStats = fs.statSync(localPath);
        if (fileStats.isDirectory()) {
          fs.rmSync(localPath, { recursive: true, force: true });
        } else {
          fs.unlinkSync(localPath);
        }
      }
    } catch (error) {
      logger.error('Error deleting dataset file:', error);
    }

    // Delete database record
    await prisma.dataset.delete({
      where: { id: datasetId },
    });

    const publicIds = dataset.records.flatMap((record) => {
      if (!record.rawData || typeof record.rawData !== 'object' || Array.isArray(record.rawData)) return [];
      const publicId = (record.rawData as Record<string, unknown>).cloudinaryPublicId;
      return typeof publicId === 'string' ? [publicId] : [];
    });
    try {
      await deleteCloudinaryImages(publicIds);
    } catch {
      logger.error('Error deleting Cloudinary dataset images');
    }

    logger.info(`Dataset deleted: ${datasetId}`);
  }

  /**
   * Publish dataset and create tasks from records.
   * Uses createMany for performance — avoids per-row transaction timeouts on large datasets.
   */
  async publishDataset(datasetId: string, actorId: string) {
    const dataset = await prisma.dataset.findUnique({
      where: { id: datasetId },
      include: {
        records: { orderBy: { recordNumber: 'asc' } },
      },
    });

    if (!dataset) {
      throw new AppError('Dataset not found', 404);
    }

    if (dataset.approvalStatus !== 'approved') {
      throw new AppError('Dataset must be approved and its budget authorized before publishing', 403);
    }

    if (dataset.rewardPolicyVersion === 'split_80_20_v1' && (
      dataset.totalRewardLamports === null ||
      dataset.contributorPoolLamports === null ||
      dataset.validatorPoolLamports === null ||
      dataset.budgetAuthorizedLamports !== dataset.totalRewardLamports ||
      dataset.budgetAuthorizedContributorLamports !== dataset.contributorPoolLamports ||
      dataset.budgetAuthorizedValidatorLamports !== dataset.validatorPoolLamports
    )) {
      throw new AppError('Dataset budget changed after approval. Request fresh admin approval before publishing', 409);
    }

    if (dataset.records.length === 0) {
      throw new AppError('Dataset has no records to publish', 400);
    }

    const existingTasks = await prisma.task.count({ where: { datasetId } });
    if (existingTasks > 0) {
      throw new AppError('Dataset is already published', 400);
    }

    await prisma.task.createMany({
      data: dataset.records.map((record) => ({
        title: `${dataset.name} - Record ${record.recordNumber}`,
        description: `Label record ${record.recordNumber} from dataset ${dataset.name}`,
        reward: dataset.rewardPerRecord,
        requiredLabels: dataset.maxLabelsPerRecord,
        consensusThreshold: dataset.consensusThreshold,
        status: 'pending',
        datasetId: dataset.id,
        recordId: record.id,
      })),
    });

    const tasksCreated = dataset.records.length;
    logger.info(`Dataset published: ${dataset.id} by user ${actorId}; tasks created=${tasksCreated}`);

    return {
      datasetId: dataset.id,
      tasksCreated,
      rewardPerRecord: dataset.rewardPerRecord,
      totalRewardSOL: dataset.totalRewardSOL,
    };
  }

  async reviewDatasetBudget(params: {
    datasetId: string;
    adminId: string;
    action: 'approve' | 'reject';
    totalRewardSOL?: number;
    totalRewardLamports?: bigint;
    contributorRewardBps?: number;
  }) {
    const dataset = await prisma.dataset.findUnique({
      where: { id: params.datasetId },
      include: { _count: { select: { tasks: true } } },
    });
    if (!dataset) throw new AppError('Dataset not found', 404);
    if (dataset._count.tasks > 0) throw new AppError('Published datasets cannot have their budget approval changed', 409);
    if (dataset.createdById === params.adminId) {
      throw new AppError('Dataset owners cannot approve their own dataset budget', 403);
    }

    if (params.action === 'reject') {
      return prisma.dataset.update({
        where: { id: dataset.id },
        data: {
          approvalStatus: 'rejected',
          budgetAuthorizedLamports: null,
          budgetAuthorizedContributorLamports: null,
          budgetAuthorizedValidatorLamports: null,
          budgetAuthorizedById: params.adminId,
          budgetAuthorizedAt: new Date(),
        },
      });
    }

    const totalRewardLamports = params.totalRewardLamports ?? dataset.totalRewardLamports ?? solToLamports(params.totalRewardSOL ?? dataset.totalRewardSOL);
    const contributorRewardBps = params.contributorRewardBps ?? dataset.contributorRewardBps;
    const pools = splitRewardPools(totalRewardLamports, contributorRewardBps);
    const contributorPoolSOLPerRecord = lamportsToSol(pools.contributorLamports / BigInt(Math.max(1, dataset.totalRecords)));
    const totalRewardSOL = params.totalRewardSOL ?? lamportsToSol(totalRewardLamports);

    return prisma.dataset.update({
      where: { id: dataset.id },
      data: {
        totalRewardSOL,
        totalRewardLamports,
        contributorRewardBps,
        contributorPoolLamports: pools.contributorLamports,
        validatorPoolLamports: pools.validatorLamports,
        rewardPolicyVersion: 'split_80_20_v1',
        rewardPerRecord: contributorPoolSOLPerRecord,
        approvalStatus: 'approved',
        budgetAuthorizedLamports: totalRewardLamports,
        budgetAuthorizedContributorLamports: pools.contributorLamports,
        budgetAuthorizedValidatorLamports: pools.validatorLamports,
        budgetAuthorizedById: params.adminId,
        budgetAuthorizedAt: new Date(),
      },
    });
  }
}
