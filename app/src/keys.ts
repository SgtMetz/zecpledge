import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from 'viem'
import { deriveLoanKeys, type LoanKeys, unlockMessage } from '../../sdk/src/keys.ts'
import type { Wallet } from './bnb.ts'
import { config } from './config.ts'

export type KeyRing = (role: 'borrower' | 'lender', nonce: bigint) => LoanKeys

/**
 * Recreates the wallet's escrow keys from a signature. Nothing secret is stored: only a hash of the signature, to
 * notice a wallet that signs the same message differently each time. Such a wallet could never recover its keys.
 */
export async function unlock(wallet: Wallet): Promise<KeyRing> {
  const message = unlockMessage(config.chain.id, config.desk!)
  const signature = hexToBytes(await wallet.sign(message))
  const slot = `zecpledge:${config.chain.id}:${config.desk}:${wallet.address}`
  const print = bytesToHex(sha256(signature))
  const known = localStorage.getItem(slot) ?? bytesToHex(sha256(hexToBytes(await wallet.sign(message))))
  if (known !== print) {
    throw new Error('This wallet does not sign the same way twice, so it could not recover your keys. Please use another wallet.')
  }
  localStorage.setItem(slot, print)
  return (role, nonce) => deriveLoanKeys(signature, role, nonce)
}

/** A nonce the lender has not used before. It goes on chain, so there is nothing to remember. */
export function freshNonce(): bigint {
  return crypto.getRandomValues(new BigUint64Array(1))[0]!
}
