import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decode, LightwalletdClient, ZebraClient } from '../src/zcash.ts'
import fixtures from './fixtures/lightwalletd.json' with { type: 'json' }

// Replies recorded from the public testnet server on 2026-12-22, replayed over real HTTP.
type Reply = { status: number; headers: Record<string, string | null>; body: string }
let reply: Reply = fixtures.info
let request: { url: string; body: Buffer }
let server: Server
let url: string

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    request = { url: req.url!, body: Buffer.concat(chunks) }
    for (const [name, value] of Object.entries(reply.headers)) if (value) res.setHeader(name, value)
    res.writeHead(reply.status).end(Buffer.from(reply.body, 'hex'))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise((resolve) => server.close(resolve)))

describe('LightwalletdClient', () => {
  it('reads the height and the consensus branch', async () => {
    reply = fixtures.info
    expect(await new LightwalletdClient(`${url}/`).info()).toEqual({ height: 4774241, branchId: 0x42e13092 })
    expect(request.url).toBe('/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetLightdInfo')
  })

  it('reads unspent outputs', async () => {
    reply = fixtures.utxos
    const utxos = await new LightwalletdClient(url).utxos('t27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v')
    expect(utxos).toHaveLength(2)
    expect(utxos[0]).toEqual({
      txid: '1aa3ec94600f6367408593de1e01ce67451bc20fa18dd0f9a16097ddc9c8b274',
      index: 2,
      value: 31_250_000n,
      height: 1028500,
    })
    expect(request.body.subarray(5).toString('latin1')).toContain('t27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v')
  })

  it('treats a refused transaction as an error, even though the call itself succeeded', async () => {
    reply = fixtures.badTx
    await expect(new LightwalletdClient(url).broadcast('010203')).rejects.toThrow('failed to fill whole buffer')
  })

  it('surfaces gRPC errors sent in the headers', async () => {
    reply = fixtures.badAddress
    await expect(new LightwalletdClient(url).utxos('nonsense')).rejects.toThrow('transparent address could not be parsed')
  })

  it('refuses empty, truncated and non-gRPC replies', async () => {
    const client = new LightwalletdClient(url)
    reply = { ...fixtures.info, body: '' }
    await expect(client.info()).rejects.toThrow('empty reply')
    reply = { ...fixtures.info, body: fixtures.info.body.slice(0, 120) }
    await expect(client.info()).rejects.toThrow()
    reply = { status: 404, headers: {}, body: '' }
    await expect(client.info()).rejects.toThrow('404')
  })

  it('does not run past the end of a malformed message', () => {
    expect(() => decode(Uint8Array.of(0x0a, 0x05, 0x01))).toThrow('Malformed')
    expect(() => decode(new Uint8Array(12).fill(0xff))).toThrow('Malformed')
  })
})

describe('ZebraClient', () => {
  it('turns JSON-RPC errors into exceptions', async () => {
    const error = JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -25, message: 'nope' } })
    reply = { status: 200, headers: {}, body: Buffer.from(error).toString('hex') }
    await expect(new ZebraClient(url).broadcast('00')).rejects.toThrow('sendrawtransaction: nope')
  })
})
