import { mapHashToField } from '@noble/curves/abstract/modular.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

/** One party's Zcash key and secret for one loan. */
export interface LoanKeys {
  privateKey: Uint8Array
  publicKey: Uint8Array
  secret: Uint8Array
  /** sha256(secret), published on BNB Chain. */
  secretHash: Uint8Array
}

/** The message whose signature all of a user's escrow keys come from. */
export function unlockMessage(chainId: number, desk: string): string {
  return [
    'ZecPledge escrow keys',
    '',
    'This signature recreates the Zcash keys and secrets for your loans.',
    'Anyone who has it can take your collateral. Only sign it on a site you trust.',
    '',
    `Chain: ${chainId}`,
    `Desk: ${desk.toLowerCase()}`,
  ].join('\n')
}

/**
 * Derives the keys for a loan. The nonce is on chain for both roles (the borrower uses the loan id, the lender uses
 * lenderKeyNonce), so a wallet signature is all it takes to recover them.
 */
export function deriveLoanKeys(signature: Uint8Array, role: 'borrower' | 'lender', nonce: bigint): LoanKeys {
  if (signature.length < 64) throw new Error('Unlock signature is too short')
  const derive = (label: string, length: number) =>
    hkdf(sha256, signature, new TextEncoder().encode('zecpledge/v1'), new TextEncoder().encode(`${role}/${nonce}/${label}`), length)
  const privateKey = mapHashToField(derive('key', 48), secp256k1.Point.Fn.ORDER)
  const secret = derive('secret', 32)
  return { privateKey, publicKey: secp256k1.getPublicKey(privateKey, true), secret, secretHash: sha256(secret) }
}
