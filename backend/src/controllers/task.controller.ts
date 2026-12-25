import { Request, Response } from 'express';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { TaskService } from '../services/task.service.js';
import { ApiResponse, TaskStatus } from '../types/index.js';
import { sendZodValidationError } from '../middlewares/validation.js';
import { TaskCreateSchema } from '../lib/validations/schemas.js';
import { AppError } from '../middlewares/errorHandler.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class TaskController {
  private taskService: TaskService;

  constructor() {
    this.taskService = new TaskService();
  }

  /**
   * Get all tasks with filters and pagination
   */
  getAllTasks = asyncHandler(async (req: Request, res: Response) => {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const status = req.query.status as TaskStatus | undefined;

    const result = await this.taskService.getAllTasks(page, limit, status, req.userId);

    const response: ApiResponse = {
      success: true,
      message: 'Tasks retrieved successfully',
      data: result,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(response);
  });

  /**
   * Create a new task
   */
  createTask = asyncHandler(async (req: Request, res: Response) => {
    const parsed = TaskCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      sendZodValidationError(res, parsed.error);
      return;
    }

    const task = await this.taskService.createTask(parsed.data, req.userId!);

    const response: ApiResponse = {
      success: true,
      message: 'Task created successfully',
      data: task,
      timestamp: new Date().toISOString(),
    };

    res.status(201).json(response);
  });

  /**
   * Get task by ID
   */
  getTaskById = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const task = await this.taskService.getTaskById(id);

    const response: ApiResponse = {
      success: true,
      message: 'Task retrieved successfully',
      data: task,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(response);
  });

  getTaskImage = asyncHandler(async (req: Request, res: Response) => {
    const recordNumber = req.query.recordNumber ? Number(req.query.recordNumber) : undefined;
    const imageUrl = await this.taskService.getTaskImageUrl(
      req.params.id,
      req.userId!,
      req.user!.role,
      recordNumber
    );
    let imageResponse: globalThis.Response;
    try {
      imageResponse = await fetch(imageUrl);
    } catch {
      throw new AppError('Could not retrieve dataset image', 502);
    }

    if (!imageResponse.ok) {
      throw new AppError(
        imageResponse.status === 404 ? 'Dataset image not found' : 'Could not retrieve dataset image',
        imageResponse.status === 404 ? 404 : 502
      );
    }

    const contentType = imageResponse.headers.get('content-type');
    if (!contentType?.startsWith('image/') || !imageResponse.body) {
      throw new AppError('Cloudinary returned an invalid image response', 502);
    }

    res.status(200).set({
      'Cache-Control': 'private, no-store',
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
    });

    try {
      await pipeline(Readable.fromWeb(imageResponse.body), res);
    } catch (error) {
      res.destroy(error instanceof Error ? error : new Error('Image response stream failed'));
    }
  });

  /**
   * Get records available for a task
   */
  getTaskRecords = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const records = await this.taskService.getTaskRecords(id);

    const response: ApiResponse = {
      success: true,
      message: 'Task records retrieved successfully',
      data: records,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(response);
  });

  /**
   * Assign task to current user
   */
  assignTask = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const task = await this.taskService.assignTask(id, req.userId!);

    const response: ApiResponse = {
      success: true,
      message: 'Task assigned successfully',
      data: task,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(response);
  });

  /**
   * Return the current user's task to the available queue
   */
  unassignTask = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const task = await this.taskService.unassignTask(id, req.userId!);

    const response: ApiResponse = {
      success: true,
      message: 'Task returned to the queue',
      data: task,
      timestamp: new Date().toISOString(),
    };

    res.status(200).json(response);
  });

  /**
   * Delete a task by ID (admin only)
   */
  deleteTask = asyncHandler(async (req: Request, res: Response) => {
    await this.taskService.deleteTask(req.params.id);
    const response: ApiResponse = {
      success: true,
      message: 'Task deleted successfully',
      data: null,
      timestamp: new Date().toISOString(),
    };
    res.status(200).json(response);
  });
}
