import { sha256 } from '@noble/hashes/sha2.js'
import { describe, expect, it } from 'vitest'
import { addressToScript, encodeAddress } from '../src/address.ts'
import { bytesToHex } from '../src/bytes.ts'
import { deriveLoanKeys, unlockMessage } from '../src/keys.ts'
import { type Escrow, hash160, p2pkhScript, redeemScript } from '../src/script.ts'
import { spendEscrow } from '../src/spend.ts'
import { parseV5 } from './parseV5.ts'

const signature = new Uint8Array(65).fill(9)
const borrower = deriveLoanKeys(signature, 'borrower', 1n)
const lender = deriveLoanKeys(signature, 'lender', 77n)
const escrow: Escrow = {
  hashA: borrower.secretHash,
  hashB: lender.secretHash,
  borrowerKey: borrower.publicKey,
  lenderKey: lender.publicKey,
  seizeFrom: 1_800_000_000,
  refundFrom: 1_800_100_000,
}
const to = encodeAddress('test', 'p2pkh', new Uint8Array(20).fill(3))

describe('keys', () => {
  it('are recovered from the same signature and nonce', () => {
    expect(deriveLoanKeys(signature, 'borrower', 1n)).toEqual(borrower)
    expect(borrower.secretHash).toEqual(sha256(borrower.secret))
  })

  it('differ by role, nonce and signature', () => {
    const ids = [
      borrower,
      deriveLoanKeys(signature, 'lender', 1n),
      deriveLoanKeys(signature, 'borrower', 2n),
      deriveLoanKeys(new Uint8Array(65).fill(8), 'borrower', 1n),
    ].flatMap((k) => [bytesToHex(k.privateKey), bytesToHex(k.secret)])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('are bound to one chain and desk by the signed message', () => {
    expect(unlockMessage(97, '0xAB')).not.toBe(unlockMessage(56, '0xAB'))
    expect(unlockMessage(97, '0xAB')).toBe(unlockMessage(97, '0xab'))
  })
})

describe('redeem script', () => {
  it('fits the P2SH push limit', () => {
    expect(redeemScript(escrow).length).toBeLessThanOrEqual(520)
  })

  it('refuses times that do not fit a 4-byte script number', () => {
    expect(() => redeemScript({ ...escrow, refundFrom: 2 ** 31 })).toThrow('Timelock')
    expect(() => redeemScript({ ...escrow, seizeFrom: 5 })).toThrow('Timelock')
  })
})

describe('addresses', () => {
  it('match known mainnet and testnet prefixes', () => {
    const h = new Uint8Array(20)
    expect(encodeAddress('main', 'p2pkh', h)).toMatch(/^t1/)
    expect(encodeAddress('main', 'p2sh', h)).toMatch(/^t3/)
    expect(encodeAddress('test', 'p2pkh', h)).toMatch(/^tm/)
    expect(encodeAddress('test', 'p2sh', h)).toMatch(/^t2/)
  })

  it('round-trip to scripts and reject the wrong network, typos and shielded addresses', () => {
    expect(addressToScript('test', ` ${to} `)).toEqual(p2pkhScript(new Uint8Array(20).fill(3)))
    expect(() => addressToScript('main', to)).toThrow('mainnet')
    expect(() => addressToScript('test', `${to.slice(0, -1)}1`)).toThrow('Not a transparent')
    expect(() => addressToScript('test', 'utest1abc')).toThrow('Not a transparent')
  })
})

describe('spendEscrow', () => {
  const base = { escrow, privateKey: borrower.privateKey, to, network: 'test' as const, branchId: 0x42e13092 }
  const utxo = { txid: 'ab'.repeat(32), index: 0, value: 1_000_000n, height: 5 }

  it('sweeps every output and pays the conventional fee', () => {
    const signed = spendEscrow({ ...base, path: { kind: 'returned', b: lender.secret }, utxos: [utxo, { ...utxo, index: 1 }] })
    const { tx } = parseV5(signed.hex, [], [])
    expect(tx.inputs).toHaveLength(2)
    expect(tx.outputs[0]!.value).toBe(2_000_000n - signed.fee)
    expect(signed.sent + signed.fee).toBe(2_000_000n)
  })

  it('ignores dust and caps the inputs, so nobody can spam the escrow into being unspendable', () => {
    const dust = Array.from({ length: 1000 }, (_, i) => ({ ...utxo, index: i + 1, value: 20_000n }))
    const path = { kind: 'returned', b: lender.secret } as const
    expect(parseV5(spendEscrow({ ...base, path, utxos: [...dust, utxo] }).hex, [], []).tx.inputs).toHaveLength(1)
    expect(() => spendEscrow({ ...base, path, utxos: dust })).toThrow('Nothing to spend')

    const small = dust.map((u) => ({ ...u, value: 20_001n }))
    const signed = spendEscrow({ ...base, path, utxos: [...small, utxo] })
    expect(signed.hex.length / 2).toBeLessThan(100_000)
    expect(signed.sent).toBeGreaterThan(utxo.value)
  })

  it('sets the locktime its branch needs', () => {
    const lockTime = (path: Parameters<typeof spendEscrow>[0]['path']) =>
      parseV5(spendEscrow({ ...base, path, utxos: [utxo] }).hex, [], []).tx.lockTime
    expect(lockTime({ kind: 'returned', b: lender.secret })).toBe(0)
    expect(lockTime({ kind: 'defaulted', a: borrower.secret })).toBe(escrow.seizeFrom)
    expect(lockTime({ kind: 'undrawn' })).toBe(escrow.refundFrom)
  })

  it('refuses an empty escrow and dust', () => {
    expect(() => spendEscrow({ ...base, path: { kind: 'undrawn' }, utxos: [] })).toThrow('empty')
    expect(() => spendEscrow({ ...base, path: { kind: 'undrawn' }, utxos: [{ ...utxo, value: 15_000n }] })).toThrow('Nothing to spend')
  })

  it('hashes to the address the contract reports', () => {
    // The same inputs are asserted in contracts/test/ZcashScript.t.sol
    const fixed: Escrow = {
      hashA: new Uint8Array(32).fill(0xaa),
      hashB: new Uint8Array(32).fill(0xbb),
      borrowerKey: Uint8Array.of(2, ...new Uint8Array(32).fill(0x11)),
      lenderKey: Uint8Array.of(3, ...new Uint8Array(32).fill(0x22)),
      seizeFrom: 1_800_000_000,
      refundFrom: 1_800_100_000,
    }
    expect(bytesToHex(hash160(redeemScript(fixed)))).toMatchInlineSnapshot(`"6c11d1ff89726bda6acad12c4a6a853f6b01ab0b"`)
  })
})
