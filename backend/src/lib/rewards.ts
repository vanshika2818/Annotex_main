export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const DEFAULT_CONTRIBUTOR_REWARD_BPS = 8_000;
export const BPS_DENOMINATOR = 10_000n;

export function solToLamports(value: string | number): bigint {
  const raw = typeof value === 'number' ? value.toString() : value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(raw)) {
    throw new Error('SOL amount must be a non-negative decimal with at most 9 fractional digits');
  }

  const [whole, fraction = ''] = raw.split('.');
  return BigInt(whole) * LAMPORTS_PER_SOL + BigInt(fraction.padEnd(9, '0') || '0');
}

export function lamportsToSol(lamports: bigint): number {
  return Number(lamports) / Number(LAMPORTS_PER_SOL);
}

export function splitRewardPools(totalLamports: bigint, contributorBps = DEFAULT_CONTRIBUTOR_REWARD_BPS) {
  if (totalLamports < 0n || !Number.isInteger(contributorBps) || contributorBps < 0 || contributorBps > 10_000) {
    throw new Error('Invalid reward pool inputs');
  }

  const validatorBps = 10_000 - contributorBps;
  const validatorLamports = (totalLamports * BigInt(validatorBps)) / BPS_DENOMINATOR;
  return {
    contributorLamports: totalLamports - validatorLamports,
    validatorLamports,
  };
}

export function divideLamports(totalLamports: bigint, recipientCount: number): bigint[] {
  if (totalLamports < 0n || !Number.isInteger(recipientCount) || recipientCount < 0) {
    throw new Error('Invalid payout division inputs');
  }
  if (recipientCount === 0) return [];

  const count = BigInt(recipientCount);
  const share = totalLamports / count;
  const remainder = totalLamports % count;
  return Array.from({ length: recipientCount }, (_, index) => share + (BigInt(index) < remainder ? 1n : 0n));
}

export function payoutIdempotencyKey(recipientId: string, payoutIds: string[]): string {
  return `${recipientId}:${[...payoutIds].sort().join(',')}`;
}
