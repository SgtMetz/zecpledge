import { bytesToHex, concatBytes, hexToBytes, reversed } from './bytes.ts'
import type { Utxo } from './spend.ts'

export interface ChainInfo {
  height: number
  /** Consensus branch of the next block. Transactions must be signed for it. */
  branchId: number
}

/** The little this protocol needs from a Zcash node. */
export interface ZcashClient {
  info(): Promise<ChainInfo>
  utxos(address: string): Promise<Utxo[]>
  /** Resolves once the node has accepted the transaction into its mempool. */
  broadcast(txHex: string): Promise<void>
}

/** Zebra's JSON-RPC. */
export class ZebraClient implements ZcashClient {
  readonly url: string

  constructor(url: string) {
    this.url = url
  }

  async call<T>(method: string, ...params: unknown[]): Promise<T> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    const body = (await response.json()) as { result?: T; error?: { message: string } }
    if (body.error) throw new Error(`${method}: ${body.error.message}`)
    return body.result as T
  }

  async info(): Promise<ChainInfo> {
    const r = await this.call<{ blocks: number; consensus: { nextblock: string } }>('getblockchaininfo')
    return { height: r.blocks, branchId: Number.parseInt(r.consensus.nextblock, 16) }
  }

  async utxos(address: string): Promise<Utxo[]> {
    type Row = { txid: string; outputIndex: number; satoshis: number; height: number }
    const rows = await this.call<Row[]>('getaddressutxos', { addresses: [address] })
    return rows.map((r) => ({ txid: r.txid, index: r.outputIndex, value: BigInt(r.satoshis), height: r.height }))
  }

  async broadcast(txHex: string): Promise<void> {
    await this.call('sendrawtransaction', txHex)
  }
}

/** The lightwalletd protocol over gRPC-Web, which browsers can call without a proxy of ours. */
export class LightwalletdClient implements ZcashClient {
  readonly url: string

  constructor(url: string) {
    this.url = url.replace(/\/$/, '')
  }

  async info(): Promise<ChainInfo> {
    const info = decode(await this.unary('GetLightdInfo', new Uint8Array()))
    const branch = text(info, 6)
    if (!/^[0-9a-f]{8}$/i.test(branch)) throw new Error('The Zcash server did not report a consensus branch')
    return { height: Number(varint(info, 7)), branchId: Number.parseInt(branch, 16) }
  }

  async utxos(address: string): Promise<Utxo[]> {
    const reply = decode(await this.unary('GetAddressUtxos', field(1, new TextEncoder().encode(address))))
    return (reply.get(1) ?? []).map((row) => {
      const utxo = decode(row as Uint8Array)
      return {
        txid: bytesToHex(reversed(bytes(utxo, 1))),
        index: Number(varint(utxo, 2)),
        value: varint(utxo, 4),
        height: Number(varint(utxo, 5)),
      }
    })
  }

  async broadcast(txHex: string): Promise<void> {
    const reply = decode(await this.unary('SendTransaction', field(1, hexToBytes(txHex))))
    if (varint(reply, 1) !== 0n) throw new Error(`The Zcash server refused the transaction: ${text(reply, 2)}`)
  }

  private async unary(method: string, message: Uint8Array): Promise<Uint8Array> {
    const frame = new Uint8Array(5 + message.length)
    new DataView(frame.buffer).setUint32(1, message.length)
    frame.set(message, 5)
    const response = await fetch(`${this.url}/cash.z.wallet.sdk.rpc.CompactTxStreamer/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
      body: frame,
    })
    if (!response.ok) throw new Error(`The Zcash server answered ${response.status}`)
    let status = response.headers.get('grpc-status')
    let detail = response.headers.get('grpc-message')
    let result: Uint8Array | undefined
    const body = new Uint8Array(await response.arrayBuffer())
    for (let at = 0; at + 5 <= body.length; ) {
      const length = new DataView(body.buffer).getUint32(at + 1)
      const payload = body.slice(at + 5, at + 5 + length)
      if (body[at]! & 0x80) {
        const trailers = new TextDecoder().decode(payload)
        status = /grpc-status:\s*(\d+)/i.exec(trailers)?.[1] ?? status
        detail = /grpc-message:\s*(.*)/i.exec(trailers)?.[1]?.trim() ?? detail
      } else {
        result ??= payload
      }
      at += 5 + length
    }
    if (status !== null && status !== '0') throw new Error(`Zcash server error ${status}: ${decodeURIComponent(detail ?? '')}`)
    if (!result) throw new Error('The Zcash server sent an empty reply')
    return result
  }
}

// Just enough protobuf for the messages above.

type Fields = Map<number, (bigint | Uint8Array)[]>

function field(tag: number, value: Uint8Array): Uint8Array {
  if (value.length > 0xffff) throw new Error('Message too large')
  const length: number[] = []
  for (let n = value.length; ; n >>= 7) {
    if (n < 0x80) {
      length.push(n)
      break
    }
    length.push((n & 0x7f) | 0x80)
  }
  return concatBytes(Uint8Array.of((tag << 3) | 2, ...length), value)
}

export function decode(data: Uint8Array): Fields {
  const fields: Fields = new Map()
  let at = 0
  const readVarint = () => {
    let value = 0n
    for (let shift = 0n; ; shift += 7n) {
      const byte = data[at++]
      if (byte === undefined || shift > 63n) throw new Error('Malformed reply from the Zcash server')
      value |= BigInt(byte & 0x7f) << shift
      if (byte < 0x80) return value
    }
  }
  while (at < data.length) {
    const key = Number(readVarint())
    const wire = key & 7
    let value: bigint | Uint8Array
    if (wire === 0) value = readVarint()
    else {
      const length = wire === 2 ? Number(readVarint()) : wire === 1 ? 8 : wire === 5 ? 4 : -1
      if (length < 0 || at + length > data.length) throw new Error('Malformed reply from the Zcash server')
      value = data.slice(at, at + length)
      at += length
    }
    const tag = key >> 3
    fields.set(tag, [...(fields.get(tag) ?? []), value])
  }
  return fields
}

const varint = (f: Fields, tag: number) => (f.get(tag)?.at(-1) as bigint | undefined) ?? 0n
const bytes = (f: Fields, tag: number) => (f.get(tag)?.at(-1) as Uint8Array | undefined) ?? new Uint8Array()
const text = (f: Fields, tag: number) => new TextDecoder().decode(bytes(f, tag))
