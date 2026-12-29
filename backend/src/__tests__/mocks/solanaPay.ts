import { mockSolanaState } from './solanaWeb3.js';

export const encodeURL = () => new URL('https://solana.com');
export const findReference = async () => {
  if (mockSolanaState.signatures.length === 0) throw new Error('Reference not found');
  return { signature: mockSolanaState.signatures[0].signature };
};
export const validateTransfer = async () => {
  if (mockSolanaState.failValidation) throw new Error('Mock transfer mismatch');
  return {};
};
