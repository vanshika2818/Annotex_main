import { describe, expect, it } from '@jest/globals';
import { canAccessTaskImage } from '../image-access.js';
import { UserRole } from '../../types/index.js';

const task = {
  datasetOwnerId: 'owner-id',
  taskStatus: 'in_progress',
  assignedToId: 'contributor-id',
};

describe('canAccessTaskImage', () => {
  it('allows administrators, validators, dataset owners, and the assigned contributor', () => {
    expect(canAccessTaskImage(task, 'other-id', UserRole.ADMIN)).toBe(true);
    expect(canAccessTaskImage(task, 'other-id', UserRole.VALIDATOR)).toBe(true);
    expect(canAccessTaskImage(task, 'owner-id', UserRole.CONTRIBUTOR)).toBe(true);
    expect(canAccessTaskImage(task, 'CONTRIBUTOR-ID', UserRole.CONTRIBUTOR)).toBe(true);
  });

  it('allows contributors to view unassigned pending tasks, but denies other contributors', () => {
    expect(canAccessTaskImage(
      { ...task, taskStatus: 'pending', assignedToId: null },
      'other-id',
      UserRole.CONTRIBUTOR
    )).toBe(true);
    expect(canAccessTaskImage(task, 'other-id', UserRole.CONTRIBUTOR)).toBe(false);
  });
});
