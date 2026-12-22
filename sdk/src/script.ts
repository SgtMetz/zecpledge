import { ripemd160 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concatBytes, u32le } from './bytes.ts'

/** What the redeem script commits to. Must match contracts/src/ZcashScript.sol byte for byte. */
export interface Escrow {
  hashA: Uint8Array
  hashB: Uint8Array
  borrowerKey: Uint8Array
  lenderKey: Uint8Array
  seizeFrom: number
  refundFrom: number
}

const OP_0 = 0x00
const OP_1 = 0x51
const OP_IF = 0x63
const OP_ELSE = 0x67
const OP_ENDIF = 0x68
const OP_DROP = 0x75
const OP_DUP = 0x76
const OP_SIZE = 0x82
const OP_EQUAL = 0x87
const OP_EQUALVERIFY = 0x88
const OP_SHA256 = 0xa8
const OP_HASH160 = 0xa9
const OP_CHECKSIG = 0xac
const OP_CHECKLOCKTIMEVERIFY = 0xb1

function push(data: Uint8Array): Uint8Array {
  if (data.length < 0x4c) return concatBytes(Uint8Array.of(data.length), data)
  if (data.length <= 0xff) return concatBytes(Uint8Array.of(0x4c, data.length), data)
  return concatBytes(Uint8Array.of(0x4d, data.length & 0xff, data.length >> 8), data)
}

function hashlock(hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error('A hashlock needs a 32-byte hash')
  return concatBytes(Uint8Array.of(OP_SIZE, 1, 32, OP_EQUALVERIFY, OP_SHA256), push(hash), Uint8Array.of(OP_EQUALVERIFY))
}

function timelock(time: number): Uint8Array {
  if (time < 2 ** 24 || time >= 2 ** 31) throw new Error('Timelock is outside the 4-byte script number range')
  return concatBytes(push(u32le(time)), Uint8Array.of(OP_CHECKLOCKTIMEVERIFY, OP_DROP))
}

export function redeemScript(e: Escrow): Uint8Array {
  if (e.borrowerKey.length !== 33 || e.lenderKey.length !== 33) throw new Error('Keys must be compressed')
  return concatBytes(
    Uint8Array.of(OP_IF),
    hashlock(e.hashB),
    push(e.borrowerKey),
    Uint8Array.of(OP_ELSE, OP_IF),
    timelock(e.seizeFrom),
    hashlock(e.hashA),
    push(e.lenderKey),
    Uint8Array.of(OP_ELSE),
    timelock(e.refundFrom),
    push(e.borrowerKey),
    Uint8Array.of(OP_ENDIF, OP_ENDIF, OP_CHECKSIG),
  )
}

/** Which branch of the redeem script a spend takes. */
export type Path = { kind: 'returned'; b: Uint8Array } | { kind: 'defaulted'; a: Uint8Array } | { kind: 'undrawn' }

export function scriptSig(path: Path, signature: Uint8Array, redeem: Uint8Array): Uint8Array {
  switch (path.kind) {
    case 'returned':
      return concatBytes(push(signature), push(path.b), Uint8Array.of(OP_1), push(redeem))
    case 'defaulted':
      return concatBytes(push(signature), push(path.a), Uint8Array.of(OP_1, OP_0), push(redeem))
    case 'undrawn':
      return concatBytes(push(signature), Uint8Array.of(OP_0, OP_0), push(redeem))
  }
}

export function p2pkhScriptSig(signature: Uint8Array, publicKey: Uint8Array): Uint8Array {
  return concatBytes(push(signature), push(publicKey))
}

export function hash160(data: Uint8Array): Uint8Array {
  return ripemd160(sha256(data))
}

export function p2shScript(scriptHash: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(OP_HASH160), push(scriptHash), Uint8Array.of(OP_EQUAL))
}

export function p2pkhScript(keyHash: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(OP_DUP, OP_HASH160), push(keyHash), Uint8Array.of(OP_EQUALVERIFY, OP_CHECKSIG))
}
