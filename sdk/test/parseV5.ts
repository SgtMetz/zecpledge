import { bytesToHex, hexToBytes, reversed } from '../src/bytes.ts'
import { hash, type ShieldedDigests, type Tx } from '../src/tx.ts'

/** Parses a full v5 transaction, shielded parts included, so the official ZIP 244 vectors can be checked. */
export function parseV5(hex: string, amounts: bigint[], scriptPubKeys: Uint8Array[]): { tx: Tx; shielded: ShieldedDigests } {
  const data = hexToBytes(hex)
  const view = new DataView(data.buffer, data.byteOffset)
  let at = 0
  const skip = (n: number) => {
    at += n
    return at - n
  }
  const take = (n: number) => data.slice(skip(n), at)
  const u32 = () => view.getUint32(skip(4), true)
  const u64 = () => view.getBigUint64(skip(8), true)
  const size = () => {
    const first = take(1)[0]!
    if (first < 0xfd) return first
    if (first === 0xfd) return view.getUint16(skip(2), true)
    return u32()
  }
  const list = <T>(read: (i: number) => T) => Array.from({ length: size() }, (_, i) => read(i))

  at = 8 // version and version group id
  const branchId = u32()
  const lockTime = u32()
  const expiryHeight = u32()
  const inputs = list((i) => ({
    txid: bytesToHex(reversed(take(32))),
    index: u32(),
    scriptSig: take(size()),
    sequence: u32(),
    value: amounts[i] ?? 0n,
    scriptPubKey: scriptPubKeys[i] ?? new Uint8Array(),
  }))
  const outputs = list(() => ({ value: u64(), script: take(size()) }))

  const spends = list(() => ({ cv: take(32), nullifier: take(32), rk: take(32) }))
  const saplingOutputs = list(() => ({ cv: take(32), cmu: take(32), epk: take(32), enc: take(580), out: take(80) }))
  let sapling = hash('ZTxIdSaplingHash')
  if (spends.length + saplingOutputs.length > 0) {
    const balance = take(8)
    const anchor = spends.length ? take(32) : new Uint8Array()
    at += spends.length * (192 + 64) + saplingOutputs.length * 192 + 64
    const spendsDigest = spends.length
      ? hash(
          'ZTxIdSSpendsHash',
          hash('ZTxIdSSpendCHash', ...spends.map((s) => s.nullifier)),
          hash('ZTxIdSSpendNHash', ...spends.flatMap((s) => [s.cv, anchor, s.rk])),
        )
      : hash('ZTxIdSSpendsHash')
    const outputsDigest = saplingOutputs.length
      ? hash(
          'ZTxIdSOutputHash',
          hash('ZTxIdSOutC__Hash', ...saplingOutputs.flatMap((o) => [o.cmu, o.epk, o.enc.slice(0, 52)])),
          hash('ZTxIdSOutM__Hash', ...saplingOutputs.map((o) => o.enc.slice(52, 564))),
          hash('ZTxIdSOutN__Hash', ...saplingOutputs.flatMap((o) => [o.cv, o.enc.slice(564), o.out])),
        )
      : hash('ZTxIdSOutputHash')
    sapling = hash('ZTxIdSaplingHash', spendsDigest, outputsDigest, balance)
  }

  const actions = list(() => ({ cv: take(32), nf: take(32), rk: take(32), cmx: take(32), epk: take(32), enc: take(580), out: take(80) }))
  let orchard = hash('ZTxIdOrchardHash')
  if (actions.length) {
    const flagsBalanceAnchor = take(1 + 8 + 32)
    orchard = hash(
      'ZTxIdOrchardHash',
      hash('ZTxIdOrcActCHash', ...actions.flatMap((x) => [x.nf, x.cmx, x.epk, x.enc.slice(0, 52)])),
      hash('ZTxIdOrcActMHash', ...actions.map((x) => x.enc.slice(52, 564))),
      hash('ZTxIdOrcActNHash', ...actions.flatMap((x) => [x.cv, x.rk, x.enc.slice(564), x.out])),
      flagsBalanceAnchor,
    )
  }
  return { tx: { branchId, lockTime, expiryHeight, inputs, outputs }, shielded: { sapling, orchard } }
}
