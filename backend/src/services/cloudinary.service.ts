import { v2 as cloudinary } from 'cloudinary';
import { randomUUID } from 'crypto';
import type { UploadApiResponse } from 'cloudinary';
import { AppError } from '../middlewares/errorHandler.js';

type CloudinaryAsset = {
  publicId: string;
  url: string;
};

function configureCloudinary(): void {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    throw new AppError('Cloudinary image storage is not configured', 503);
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });
}

export async function uploadDatasetImage(filePath: string, datasetId: string): Promise<CloudinaryAsset> {
  configureCloudinary();

  const publicId = `annotex/datasets/${datasetId}/${randomUUID()}`;
  const result = await new Promise<UploadApiResponse>((resolve, reject) => {
    cloudinary.uploader.upload_large(filePath, {
      chunk_size: 20 * 1024 * 1024,
      overwrite: false,
      public_id: publicId,
      resource_type: 'image',
      type: 'authenticated',
      unique_filename: false,
      use_filename: false,
    }, (error, uploadResult) => {
      if (error) {
        reject(error);
      } else if (uploadResult) {
        resolve(uploadResult);
      } else {
        reject(new AppError('Cloudinary returned an empty upload response', 502));
      }
    });
  });

  if (!result.public_id) {
    throw new AppError('Cloudinary did not return an image identifier', 502);
  }

  return {
    publicId: result.public_id,
    url: cloudinary.url(result.public_id, {
      resource_type: 'image',
      secure: true,
      type: 'authenticated',
    }),
  };
}

export function getAuthenticatedImageUrl(publicId: string): string {
  configureCloudinary();

  return cloudinary.url(publicId, {
    resource_type: 'image',
    secure: true,
    sign_url: true,
    type: 'authenticated',
  });
}

export async function deleteCloudinaryImages(publicIds: string[]): Promise<void> {
  if (publicIds.length === 0) return;
  configureCloudinary();

  await Promise.all(
    publicIds.map((publicId) =>
      cloudinary.uploader.destroy(publicId, {
        invalidate: true,
        resource_type: 'image',
        type: 'authenticated',
      })
    )
  );
}
