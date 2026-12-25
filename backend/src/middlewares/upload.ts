import fs from 'fs';
import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import { config } from '../config/index.js';
import { logger } from '../config/logger.js';
import { AppError } from './errorHandler.js';

// Ensure upload directory exists
const uploadDir = path.resolve(config.upload.uploadPath);
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

/**
 * Configure multer storage
 */
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadDir);
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1E9)}`;
    const ext = path.extname(file.originalname);
    const name = path.basename(file.originalname, ext);
    cb(null, `${name}-${uniqueSuffix}${ext}`);
  },
});

/**
 * File filter to validate file types
 */
const fileFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  // Allowed file extensions
  const allowedExts = ['.csv', '.json', '.zip', '.jpg', '.jpeg', '.png', '.gif', '.webp'];
  const ext = path.extname(file.originalname).toLowerCase();

  if (allowedExts.includes(ext)) {
    cb(null, true);
  } else {
    cb(new AppError(`Invalid file type. Allowed types: ${allowedExts.join(', ')}`, 400));
  }
};

/**
 * Multer upload configuration
 */
export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: config.upload.maxFileSize,
  },
});

export function cleanupUploadedFile(req: Request, res: Response, next: NextFunction): void {
  const uploadedPath = req.file?.path;
  if (uploadedPath) {
    const cleanup = () => {
      if (res.locals.keepUploadedFile === true) return;
      void fs.promises.rm(uploadedPath, { force: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          logger.error('Failed to remove temporary dataset upload', error);
        }
      });
    };

    res.once('finish', cleanup);
    res.once('close', cleanup);
  }

  next();
}
