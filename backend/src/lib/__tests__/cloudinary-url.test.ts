import { afterEach, describe, expect, it } from '@jest/globals';
import { getAuthenticatedImageUrl } from '../../services/cloudinary.service.js';

const originalEnvironment = {
  cloudName: process.env.CLOUDINARY_CLOUD_NAME,
  apiKey: process.env.CLOUDINARY_API_KEY,
  apiSecret: process.env.CLOUDINARY_API_SECRET,
};

afterEach(() => {
  if (originalEnvironment.cloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
  else process.env.CLOUDINARY_CLOUD_NAME = originalEnvironment.cloudName;
  if (originalEnvironment.apiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
  else process.env.CLOUDINARY_API_KEY = originalEnvironment.apiKey;
  if (originalEnvironment.apiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
  else process.env.CLOUDINARY_API_SECRET = originalEnvironment.apiSecret;
});

describe('getAuthenticatedImageUrl', () => {
  it('creates a signed authenticated URL without image transformations', () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
    process.env.CLOUDINARY_API_KEY = 'test-key';
    process.env.CLOUDINARY_API_SECRET = 'test-secret';

    const url = getAuthenticatedImageUrl('annotex/datasets/dataset-id/image-id');

    expect(url).toMatch(/^https:\/\/res\.cloudinary\.com\/test-cloud\/image\/authenticated\/s--[^/]+--\/v1\/annotex\/datasets\/dataset-id\/image-id/);
    expect(url).not.toMatch(/\/(?:c_|q_|w_|h_)/);
  });

  it('fails explicitly when Cloudinary credentials are missing', () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;

    expect(() => getAuthenticatedImageUrl('annotex/datasets/dataset-id/image-id'))
      .toThrow('Cloudinary image storage is not configured');
  });
});
