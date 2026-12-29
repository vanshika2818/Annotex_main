export class PublicKey {
  private _val: string;
  constructor(value: string | PublicKey) {
    if (typeof value === 'string') {
      if (value.length < 32 || value.length > 44) {
        throw new Error('Invalid public key');
      }
      this._val = value;
    } else if (value && (value as PublicKey).toBase58) {
      this._val = (value as PublicKey).toBase58();
    } else {
      throw new Error('Invalid public key');
    }
  }

  toBase58(): string {
    return this._val;
  }

  toString(): string {
    return this._val;
  }

  equals(other: PublicKey): boolean {
    return this._val === (other?.toBase58?.() ?? other?.toString?.());
  }
}

export class Keypair {
  publicKey: PublicKey;
  secretKey = new Uint8Array(64);
  static generate() {
    generatedReference += 1;
    return new Keypair(new PublicKey(String(generatedReference % 9 + 1).repeat(32)));
  }
  static fromSecretKey() {
    return new Keypair();
  }
  constructor(publicKey = new PublicKey('11111111111111111111111111111111')) {
    this.publicKey = publicKey;
  }
}

let generatedReference = 0;
export const mockSolanaState = { signatures: [] as Array<{ signature: string }>, failValidation: false };
export function resetMockSolana() {
  mockSolanaState.signatures = [];
  mockSolanaState.failValidation = false;
}

export class Connection {
  rpcUrl: string;
  commitment?: string;
  constructor(rpcUrl: string, commitment?: string) {
    this.rpcUrl = rpcUrl;
    this.commitment = commitment;
  }
  async getBalance() {
    return 1000000000;
  }
  async getLatestBlockhash() {
    return { blockhash: 'mock-blockhash', lastValidBlockHeight: 1000 };
  }
  async sendTransaction() {
    return 'mock-tx-hash';
  }
  async confirmTransaction() {
    return { value: { err: null } };
  }
  async getSignaturesForAddress() {
    return mockSolanaState.signatures;
  }
}

export const LAMPORTS_PER_SOL = 1000000000;
