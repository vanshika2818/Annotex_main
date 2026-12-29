import { UserRole } from '../types/index.js';

export function isAnnotationRewardEligible(params: {
  accepted: boolean;
  datasetOwnerId: string;
  annotatorId: string;
}): boolean {
  return params.accepted && params.datasetOwnerId.toLowerCase() !== params.annotatorId.toLowerCase();
}

export function isValidationRewardEligible(params: {
  reviewerRole: UserRole;
  datasetOwnerId: string;
  annotationAuthorId: string;
  reviewerId: string;
}): boolean {
  return params.reviewerRole === UserRole.VALIDATOR &&
    params.datasetOwnerId.toLowerCase() !== params.reviewerId.toLowerCase() &&
    params.annotationAuthorId.toLowerCase() !== params.reviewerId.toLowerCase();
}
