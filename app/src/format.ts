import { formatUnits, parseUnits } from 'viem'

export const ZEC_DECIMALS = 8
export const USD_DECIMALS = 18

/** Parses what somebody typed. Unlike parseUnits, refuses extra decimals instead of rounding them. */
export function parseAmount(text: string, decimals: number): bigint | undefined {
  const match = /^(\d{1,12})(?:\.(\d*))?$/.exec(text.trim())
  if (!match || (match[2]?.length ?? 0) > decimals) return undefined
  return parseUnits(text.trim().replace(/\.$/, ''), decimals)
}

const grouped = (value: string, minimum: number) =>
  Number(value).toLocaleString('en-US', { minimumFractionDigits: minimum, maximumFractionDigits: 2 })

export function usd(value: bigint): string {
  const cents = value % 10n ** BigInt(USD_DECIMALS) !== 0n
  return `$${grouped(formatUnits(value, USD_DECIMALS), cents ? 2 : 0)}`
}

export function zec(zats: bigint): string {
  return `${formatUnits(zats, ZEC_DECIMALS)} ZEC`
}

/** Dollars per whole ZEC. */
export function perZec(value: bigint, zats: bigint): number {
  return Number(formatUnits(value, USD_DECIMALS)) / Number(formatUnits(zats, ZEC_DECIMALS))
}

export const dollars = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`

export function when(time: number): string {
  return new Date(time * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function span(seconds: number): string {
  const units: [number, string][] = [
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ]
  for (const [size, name] of units) {
    if (seconds >= size) {
      const n = Math.floor(seconds / size)
      return `${n} ${name}${n === 1 ? '' : 's'}`
    }
  }
  return 'less than a minute'
}

export const short = (text: string) => `${text.slice(0, 6)}…${text.slice(-4)}`
