import { sha256 } from '@noble/hashes/sha2.js'
import { createBase58check } from '@scure/base'
import { p2pkhScript, p2shScript } from './script.ts'

export type ZcashNetwork = 'main' | 'test'

const base58check = createBase58check(sha256)

const PREFIX = {
  main: { p2pkh: [0x1c, 0xb8], p2sh: [0x1c, 0xbd] },
  test: { p2pkh: [0x1d, 0x25], p2sh: [0x1c, 0xba] },
} as const

export function encodeAddress(network: ZcashNetwork, kind: 'p2pkh' | 'p2sh', hash: Uint8Array): string {
  if (hash.length !== 20) throw new Error('Address payload must be 20 bytes')
  return base58check.encode(Uint8Array.of(...PREFIX[network][kind], ...hash))
}

/** The output script that pays a transparent address. Throws if the address is not valid on this network. */
export function addressToScript(network: ZcashNetwork, address: string): Uint8Array {
  let payload: Uint8Array
  try {
    payload = base58check.decode(address.trim())
  } catch {
    throw new Error('Not a transparent Zcash address')
  }
  const hash = payload.slice(2)
  const is = (p: readonly number[]) => payload.length === 22 && payload[0] === p[0] && payload[1] === p[1]
  if (is(PREFIX[network].p2pkh)) return p2pkhScript(hash)
  if (is(PREFIX[network].p2sh)) return p2shScript(hash)
  throw new Error(`Not a transparent ${network === 'main' ? 'mainnet' : 'testnet'} address`)
}
