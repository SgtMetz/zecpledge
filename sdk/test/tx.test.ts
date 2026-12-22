import { readFileSync } from 'node:fs'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { describe, expect, it } from 'vitest'
import { bytesToHex, hexToBytes, reversed } from '../src/bytes.ts'
import { conventionalFee, serialize, sighash, signInput, type Tx, txid } from '../src/tx.ts'
import { parseV5 } from './parseV5.ts'

type Vector = [
  tx: string,
  txid: string,
  auth: string,
  amounts: number[],
  scripts: string[],
  input: number | null,
  shielded: string,
  all: string | null,
]
const vectors = (JSON.parse(readFileSync(new URL('./vectors/zip_0244.json', import.meta.url), 'utf8')) as unknown[]).slice(2) as Vector[]

describe('official ZIP 244 vectors', () => {
  it('covers transactions with and without transparent inputs', () => {
    expect(vectors).toHaveLength(10)
    expect(vectors.filter((v) => v[7])).toHaveLength(6)
  })

  it.each(vectors.map((v, i) => [i, v] as const))('vector %i', (_, v) => {
    const { tx, shielded } = parseV5(v[0], v[3].map(BigInt), v[4].map(hexToBytes))
    expect(txid(tx, shielded)).toBe(bytesToHex(reversed(hexToBytes(v[1]))))
    if (v[5] !== null && v[7]) expect(bytesToHex(sighash(tx, v[5], shielded))).toBe(v[7])
  })
})

const tx: Tx = {
  branchId: 0x42e13092,
  lockTime: 7,
  expiryHeight: 9,
  inputs: [
    { txid: '11'.repeat(32), index: 1, sequence: 0xfffffffe, value: 5n, scriptPubKey: Uint8Array.of(0x51), scriptSig: new Uint8Array(300) },
  ],
  outputs: [{ value: 3n, script: new Uint8Array(23) }],
}

describe('transparent v5 transactions', () => {
  it('serializes in a form that parses back to the same transaction', () => {
    const parsed = parseV5(bytesToHex(serialize(tx)), [5n], [Uint8Array.of(0x51)])
    expect(parsed.tx).toEqual(tx)
    expect(txid(parsed.tx, parsed.shielded)).toBe(txid(tx))
  })

  it('does not let a scriptSig change the transaction id', () => {
    const other = { ...tx, inputs: [{ ...tx.inputs[0]!, scriptSig: Uint8Array.of(1) }] }
    expect(txid(other)).toBe(txid(tx))
  })

  it('signs with a low-S signature that verifies', () => {
    const key = new Uint8Array(32).fill(7)
    const signature = signInput(tx, 0, key)
    expect(signature.at(-1)).toBe(1)
    const der = signature.slice(0, -1)
    expect(secp256k1.verify(der, sighash(tx, 0), secp256k1.getPublicKey(key), { prehash: false, format: 'der', lowS: true })).toBe(true)
  })

  it('charges the ZIP 317 fee', () => {
    // 36 + 3 + 300 + 4 = 343 input bytes: three logical actions
    expect(conventionalFee(tx)).toBe(15000n)
    expect(conventionalFee({ ...tx, inputs: [{ ...tx.inputs[0]!, scriptSig: new Uint8Array(100) }] })).toBe(10000n)
  })
})
