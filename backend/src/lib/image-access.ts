import { UserRole } from '../types/index.js';

export type TaskImageAccess = {
  datasetOwnerId: string;
  taskStatus: string;
  assignedToId: string | null;
};

export function canAccessTaskImage(
  task: TaskImageAccess,
  userId: string,
  role: UserRole
): boolean {
  if (
    role === UserRole.ADMIN ||
    role === UserRole.VALIDATOR ||
    task.datasetOwnerId.toLowerCase() === userId.toLowerCase()
  ) {
    return true;
  }

  if (task.assignedToId?.toLowerCase() === userId.toLowerCase()) {
    return true;
  }

  return task.taskStatus === 'pending' && task.assignedToId === null;
}
