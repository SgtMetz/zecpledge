import { describe, expect, it } from 'vitest'
import type { Utxo } from '../../sdk/src/spend.ts'
import { parseAmount, perZec, span, usd, zec } from '../src/format.ts'
import { summarize } from '../src/zec.ts'

describe('parseAmount', () => {
  it('reads plain decimals exactly', () => {
    expect(parseAmount(' 0.12345678 ', 8)).toBe(12_345_678n)
    expect(parseAmount('1.', 8)).toBe(100_000_000n)
    expect(parseAmount('400', 18)).toBe(400n * 10n ** 18n)
  })

  it('refuses what it would have to guess at or round', () => {
    for (const text of ['', '.', '1,5', '1e3', '-1', '0x10', '1 000', '0.123456789']) expect(parseAmount(text, 8)).toBeUndefined()
  })
})

describe('display', () => {
  it('shows money and time the way people write them', () => {
    expect(usd(1008n * 10n ** 18n)).toBe('$1,008')
    expect(usd(85n * 10n ** 17n)).toBe('$8.50')
    expect(zec(150_000_000n)).toBe('1.5 ZEC')
    expect(perZec(1000n * 10n ** 18n, 200_000_000n)).toBe(500)
    expect([span(30), span(60), span(7200), span(86400 * 3)]).toEqual(['less than a minute', '1 minute', '2 hours', '3 days'])
  })
})

describe('summarize', () => {
  const utxo = (value: bigint, height: number): Utxo => ({ txid: 'ab'.repeat(32), index: 0, value, height })

  it('counts only buried payments as settled', () => {
    const view = summarize([utxo(60_000_000n, 98), utxo(40_000_000n, 99)], 100, 3)
    expect(view).toMatchObject({ total: 100_000_000n, settled: 60_000_000n, confirmations: 2 })
    expect(summarize([utxo(60_000_000n, 98), utxo(40_000_000n, 99)], 101, 3).settled).toBe(100_000_000n)
  })

  it('does not mistake unmined payments or dust for collateral', () => {
    expect(summarize([utxo(60_000_000n, 0)], 100, 1).settled).toBe(0n)
    expect(summarize([utxo(1n, 5)], 100, 1)).toMatchObject({ total: 0n, utxos: [] })
  })
})
