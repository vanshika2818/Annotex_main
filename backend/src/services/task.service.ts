import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { AppError } from '../middlewares/errorHandler.js';
import { TaskStatus, UserRole } from '../types/index.js';
import { getAuthenticatedImageUrl } from './cloudinary.service.js';
import { canAccessTaskImage } from '../lib/image-access.js';

export class TaskService {
  /**
   * Get all tasks with filters and pagination
   */
  async getAllTasks(page: number = 1, limit: number = 10, status?: TaskStatus, userId?: string) {
    const skip = (page - 1) * limit;

    const where = status ? { status } : undefined;
    const [tasks, total] = await Promise.all([
      prisma.task.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          dataset: true,
          assignedTo: true,
          _count: {
            select: { labels: true },
          },
          ...(userId
            ? {
                labels: {
                  where: { contributorId: userId },
                  select: { id: true },
                  take: 1,
                },
              }
            : {}),
        },
      }),
      prisma.task.count({ where }),
    ]);

    return {
      tasks: tasks.map(({ _count, labels, ...task }) => ({
        ...task,
        submittedLabels: _count.labels,
        hasSubmittedLabel: Boolean(labels?.length),
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Create a new task
   */
  async createTask(taskData: {
    title: string;
    description: string;
    reward: number;
    datasetId: string;
    requiredLabels?: number;
    consensusThreshold?: number;
    metadata?: Record<string, any>;
  }, createdById: string) {
    // Verify dataset exists
    const dataset = await prisma.dataset.findUnique({
      where: { id: taskData.datasetId },
    });

    if (!dataset) {
      throw new AppError('Dataset not found', 404);
    }

    const task = await prisma.task.create({
      data: {
        title: taskData.title,
        description: taskData.description,
        reward: taskData.reward,
        datasetId: taskData.datasetId,
        requiredLabels: taskData.requiredLabels,
        consensusThreshold: taskData.consensusThreshold,
        metadata: taskData.metadata,
        status: TaskStatus.PENDING,
      },
      include: {
        dataset: true,
        assignedTo: true,
      },
    });

    logger.info(`Task created: ${task.id} by user ${createdById}`);

    return task;
  }

  /**
   * Get task by ID
   */
  async getTaskById(taskId: string) {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      include: {
        dataset: true,
        record: true,
        assignedTo: true,
        labels: true,
      },
    });

    if (!task) {
      throw new AppError('Task not found', 404);
    }

    return task;
  }

  async getTaskImageUrl(
    taskId: string,
    userId: string,
    role: UserRole,
    recordNumber?: number
  ): Promise<string> {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      include: {
        dataset: { select: { createdById: true } },
        record: { select: { recordNumber: true, rawData: true } },
      },
    });

    if (!task) {
      throw new AppError('Task not found', 404);
    }

    if (!canAccessTaskImage({
      datasetOwnerId: task.dataset.createdById,
      taskStatus: task.status,
      assignedToId: task.assignedToId,
    }, userId, role)) {
      throw new AppError('You are not allowed to view this dataset image', 403);
    }

    if (task.record && recordNumber && recordNumber !== task.record.recordNumber) {
      throw new AppError('Dataset image not found for this task', 404);
    }

    const record = recordNumber && recordNumber !== task.record?.recordNumber
      ? await prisma.dataRecord.findFirst({
          where: { datasetId: task.datasetId, recordNumber },
          select: { rawData: true },
        })
      : task.record;
    const rawData = record?.rawData;
    const publicId = rawData && typeof rawData === 'object' && !Array.isArray(rawData)
      ? (rawData as Record<string, unknown>).cloudinaryPublicId
      : undefined;

    if (typeof publicId !== 'string' || !publicId) {
      throw new AppError('Cloudinary image not found for this task', 404);
    }
    const expectedPrefix = `annotex/datasets/${task.datasetId}/`;
    if (
      !publicId.startsWith(expectedPrefix) ||
      !/^[\da-f-]{36}$/i.test(publicId.slice(expectedPrefix.length))
    ) {
      throw new AppError('Cloudinary image not found for this task', 404);
    }

    return getAuthenticatedImageUrl(publicId);
  }

  /**
   * Fetch records for a task.
   */
  async getTaskRecords(taskId: string) {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      include: {
        dataset: true,
        record: true,
      },
    });

    if (!task) {
      throw new AppError('Task not found', 404);
    }

    if (task.record) {
      return {
        taskId: task.id,
        datasetId: task.datasetId,
        records: [task.record],
      };
    }

    const records = await prisma.dataRecord.findMany({
      where: { datasetId: task.datasetId },
      orderBy: { recordNumber: 'asc' },
      take: 100,
    });

    return {
      taskId: task.id,
      datasetId: task.datasetId,
      records,
    };
  }

  /**
   * Assign task to user
   */
  async assignTask(taskId: string, userId: string) {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new AppError('Task not found', 404);
    }

    const isAvailable =
      task.status === TaskStatus.PENDING ||
      task.status === TaskStatus.IN_PROGRESS ||
      (task.status === TaskStatus.LABELED && task.submittedLabels < task.requiredLabels);

    if (!isAvailable) {
      throw new AppError('Task is not available for assignment', 400);
    }

    if (task.assignedToId) {
      if (task.assignedToId.toLowerCase() === userId.toLowerCase()) {
        // Already assigned to this user — return task directly
        return prisma.task.findUnique({
          where: { id: taskId },
          include: { dataset: true, assignedTo: true },
        });
      }
      // Task is assigned to a different contributor
      if (task.status === TaskStatus.IN_PROGRESS) {
        throw new AppError('Task is currently assigned to another contributor', 400);
      }
    }

    // Check if user already submitted a label for this task
    const existingLabel = await prisma.label.findFirst({
      where: {
        taskId,
        contributorId: userId,
      },
    });

    if (existingLabel) {
      throw new AppError('You have already submitted a label for this task', 400);
    }

    const updatedTask = await prisma.task.update({
      where: { id: taskId },
      data: {
        assignedToId: userId,
        status: TaskStatus.IN_PROGRESS,
      },
      include: {
        dataset: true,
        assignedTo: true,
      },
    });

    logger.info(`Task ${taskId} assigned to user ${userId}`);

    return updatedTask;
  }

  /**
   * Return an in-progress task to the available queue.
   */
  async unassignTask(taskId: string, userId: string) {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new AppError('Task not found', 404);
    }

    if (task.status !== TaskStatus.IN_PROGRESS || task.assignedToId !== userId) {
      throw new AppError('Only the assigned contributor can leave this task', 403);
    }

    const updatedTask = await prisma.task.update({
      where: { id: taskId },
      data: {
        assignedToId: null,
        status: TaskStatus.PENDING,
      },
      include: {
        dataset: true,
        assignedTo: true,
      },
    });

    logger.info(`Task ${taskId} returned to the queue by user ${userId}`);

    return updatedTask;
  }

  /**
   * Update task status
   */
  async updateTaskStatus(taskId: string, status: TaskStatus) {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new AppError('Task not found', 404);
    }

    const updatedTask = await prisma.task.update({
      where: { id: taskId },
      data: {
        status,
        completedAt:
          status === TaskStatus.COMPLETED || status === TaskStatus.VALIDATED
            ? new Date()
            : null,
      },
      include: {
        dataset: true,
        assignedTo: true,
      },
    });

    logger.info(`Task ${taskId} status updated to ${status}`);

    return updatedTask;
  }
  /**
   * Delete a task by ID (admin only)
   */
  async deleteTask(taskId: string) {
    const task = await prisma.task.findUnique({ where: { id: taskId } });
    if (!task) throw new AppError('Task not found', 404);
    // Labels cascade-delete via prisma schema onDelete, but delete explicitly for safety
    await prisma.label.deleteMany({ where: { taskId } });
    await prisma.task.delete({ where: { id: taskId } });
    logger.info(`Task ${taskId} deleted`);
  }
}
