import { describe, expect, it } from '@jest/globals';
import { divideLamports, solToLamports, splitRewardPools } from '../rewards.js';
import { isAnnotationRewardEligible, isValidationRewardEligible } from '../reward-eligibility.js';
import { UserRole } from '../../types/index.js';

describe('integer reward allocation', () => {
  it('converts SOL to exact lamports and rejects sub-lamport precision', () => {
    expect(solToLamports('1.000000001')).toBe(1_000_000_001n);
    expect(solToLamports('0')).toBe(0n);
    expect(() => solToLamports('0.0000000001')).toThrow(/at most 9 fractional digits/);
  });

  it('keeps the exact budget while splitting the validator floor and contributor remainder', () => {
    const pool = splitRewardPools(101n, 8_000);
    expect(pool.validatorLamports).toBe(20n);
    expect(pool.contributorLamports).toBe(81n);
    expect(pool.validatorLamports + pool.contributorLamports).toBe(101n);
  });

  it('divides deterministically and never allocates more than the input budget', () => {
    const shares = divideLamports(10n, 3);
    expect(shares).toEqual([4n, 3n, 3n]);
    expect(shares.reduce((sum, amount) => sum + amount, 0n)).toBe(10n);
    expect(divideLamports(10n, 0)).toEqual([]);
  });
});

describe('reward eligibility and conflicts of interest', () => {
  it('pays only accepted annotation work by a non-owner', () => {
    expect(isAnnotationRewardEligible({ accepted: true, datasetOwnerId: 'owner', annotatorId: 'worker' })).toBe(true);
    expect(isAnnotationRewardEligible({ accepted: false, datasetOwnerId: 'owner', annotatorId: 'worker' })).toBe(false);
    expect(isAnnotationRewardEligible({ accepted: true, datasetOwnerId: 'owner', annotatorId: 'OWNER' })).toBe(false);
  });

  it('allows accepted and rejected validation work only for a validator who is neither owner nor author', () => {
    const eligible = { reviewerRole: UserRole.VALIDATOR, datasetOwnerId: 'owner', annotationAuthorId: 'author', reviewerId: 'reviewer' };
    expect(isValidationRewardEligible(eligible)).toBe(true);
    expect(isValidationRewardEligible({ ...eligible, reviewerRole: UserRole.ADMIN })).toBe(false);
    expect(isValidationRewardEligible({ ...eligible, reviewerId: 'owner' })).toBe(false);
    expect(isValidationRewardEligible({ ...eligible, reviewerId: 'author' })).toBe(false);
    // The helper has no decision filter: legitimate accepted and rejected decisions are both eligible.
    expect(isValidationRewardEligible({ ...eligible })).toBe(true);
  });
});
