import { secp256k1 } from '@noble/curves/secp256k1.js'
import { blake2b } from '@noble/hashes/blake2.js'
import { bytesToHex, compactSize, concatBytes, hexToBytes, reversed, u32le, u64le } from './bytes.ts'

/** Transparent-only Zcash v5 transactions (ZIP 225), with ZIP 244 ids and signature hashes. */
export interface Tx {
  branchId: number
  lockTime: number
  expiryHeight: number
  inputs: TxInput[]
  outputs: TxOutput[]
}

export interface TxInput {
  /** Display byte order, as shown by explorers. */
  txid: string
  index: number
  sequence: number
  /** Value and script of the output being spent. Both are signed. */
  value: bigint
  scriptPubKey: Uint8Array
  scriptSig?: Uint8Array
}

export interface TxOutput {
  value: bigint
  script: Uint8Array
}

const VERSION = 0x80000005
const VERSION_GROUP_ID = 0x26a7270a
const SIGHASH_ALL = 1

const text = new TextEncoder()

export function hash(personalization: string | Uint8Array, ...parts: Uint8Array[]): Uint8Array {
  const p = typeof personalization === 'string' ? text.encode(personalization) : personalization
  return blake2b(concatBytes(...parts), { dkLen: 32, personalization: p })
}

const prevout = (i: TxInput) => concatBytes(reversed(hexToBytes(i.txid)), u32le(i.index))
const withLength = (script: Uint8Array) => concatBytes(compactSize(script.length), script)
const output = (o: TxOutput) => concatBytes(u64le(o.value), withLength(o.script))

function digests(tx: Tx) {
  return {
    header: hash(
      'ZTxIdHeadersHash',
      u32le(VERSION),
      u32le(VERSION_GROUP_ID),
      u32le(tx.branchId),
      u32le(tx.lockTime),
      u32le(tx.expiryHeight),
    ),
    prevouts: hash('ZTxIdPrevoutHash', ...tx.inputs.map(prevout)),
    sequences: hash('ZTxIdSequencHash', ...tx.inputs.map((i) => u32le(i.sequence))),
    outputs: hash('ZTxIdOutputsHash', ...tx.outputs.map(output)),
  }
}

/** Digests of a transaction's shielded parts. This SDK only builds transactions without any. */
export interface ShieldedDigests {
  sapling: Uint8Array
  orchard: Uint8Array
}

const NO_SHIELDED: ShieldedDigests = { sapling: hash('ZTxIdSaplingHash'), orchard: hash('ZTxIdOrchardHash') }

function combine(tx: Tx, header: Uint8Array, transparent: Uint8Array, shielded: ShieldedDigests): Uint8Array {
  return hash(concatBytes(text.encode('ZcashTxHash_'), u32le(tx.branchId)), header, transparent, shielded.sapling, shielded.orchard)
}

export function txid(tx: Tx, shielded = NO_SHIELDED): string {
  const d = digests(tx)
  const empty = tx.inputs.length === 0 && tx.outputs.length === 0
  const transparent = empty ? hash('ZTxIdTranspaHash') : hash('ZTxIdTranspaHash', d.prevouts, d.sequences, d.outputs)
  return bytesToHex(reversed(combine(tx, d.header, transparent, shielded)))
}

/** The digest signed by input `index` with SIGHASH_ALL. */
export function sighash(tx: Tx, index: number, shielded = NO_SHIELDED): Uint8Array {
  const input = tx.inputs[index]
  if (!input) throw new Error(`No input ${index}`)
  const d = digests(tx)
  const transparent = hash(
    'ZTxIdTranspaHash',
    Uint8Array.of(SIGHASH_ALL),
    d.prevouts,
    hash('ZTxTrAmountsHash', ...tx.inputs.map((i) => u64le(i.value))),
    hash('ZTxTrScriptsHash', ...tx.inputs.map((i) => withLength(i.scriptPubKey))),
    d.sequences,
    d.outputs,
    hash('Zcash___TxInHash', prevout(input), u64le(input.value), withLength(input.scriptPubKey), u32le(input.sequence)),
  )
  return combine(tx, d.header, transparent, shielded)
}

/** DER signature with the SIGHASH_ALL byte appended, ready to push in a scriptSig. */
export function signInput(tx: Tx, index: number, privateKey: Uint8Array): Uint8Array {
  const der = secp256k1.sign(sighash(tx, index), privateKey, { prehash: false, lowS: true, format: 'der' })
  return concatBytes(der, Uint8Array.of(SIGHASH_ALL))
}

function serializeInput(i: TxInput): Uint8Array {
  return concatBytes(prevout(i), withLength(i.scriptSig ?? new Uint8Array()), u32le(i.sequence))
}

export function serialize(tx: Tx): Uint8Array {
  return concatBytes(
    u32le(VERSION),
    u32le(VERSION_GROUP_ID),
    u32le(tx.branchId),
    u32le(tx.lockTime),
    u32le(tx.expiryHeight),
    compactSize(tx.inputs.length),
    ...tx.inputs.map(serializeInput),
    compactSize(tx.outputs.length),
    ...tx.outputs.map(output),
    Uint8Array.of(0, 0, 0), // no Sapling spends, Sapling outputs or Orchard actions
  )
}

/** ZIP 317 conventional fee, in zatoshis. */
export function conventionalFee(tx: Tx): bigint {
  const inputBytes = tx.inputs.reduce((n, i) => n + serializeInput(i).length, 0)
  const outputBytes = tx.outputs.reduce((n, o) => n + output(o).length, 0)
  const actions = Math.max(Math.ceil(inputBytes / 150), Math.ceil(outputBytes / 34))
  return 5000n * BigInt(Math.max(2, actions))
}
