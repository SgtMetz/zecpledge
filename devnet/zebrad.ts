import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { addressToScript, encodeAddress } from '../sdk/src/address.ts'
import { bytesToHex, compactSize, concatBytes, hexToBytes, reversed, u32le } from '../sdk/src/bytes.ts'
import { hash160, p2pkhScript, p2pkhScriptSig } from '../sdk/src/script.ts'
import { conventionalFee, serialize, signInput, type Tx, txid } from '../sdk/src/tx.ts'
import { ZebraClient } from '../sdk/src/zcash.ts'

const COINBASE_MATURITY = 100
/** Zcash measures time locks against the median time of the last 11 blocks. */
const MEDIAN_BLOCKS = 11

const MINER_KEY = new Uint8Array(32).fill(1)
const MINER_PUBKEY = secp256k1.getPublicKey(MINER_KEY, true)
const MINER_SCRIPT = p2pkhScript(hash160(MINER_PUBKEY))
const MINER_ADDRESS = encodeAddress('test', 'p2pkh', hash160(MINER_PUBKEY))

/**
 * A private Zcash chain run by a real zebrad. Regtest skips proof of work, so blocks can be mined on demand and, unlike
 * with Zebra's own `generate`, stamped with whatever time a test needs.
 */
export class Zebrad extends ZebraClient {
  private readonly stopProcess: () => Promise<void>
  private readonly spent = new Set<string>()

  private constructor(url: string, stopProcess: () => Promise<void>) {
    super(url)
    this.stopProcess = stopProcess
  }

  /** Starts a node whose first blocks are stamped `time`, with coinbase outputs ready to spend. */
  static async start(time: number, port?: number): Promise<Zebrad> {
    port ??= await freePort()
    const dir = mkdtempSync(join(tmpdir(), 'zecpledge-'))
    const config = join(dir, 'zebrad.toml')
    const template = readFileSync(new URL('zebrad.toml', import.meta.url), 'utf8')
    writeFileSync(config, template.replace('MINER_ADDRESS', MINER_ADDRESS).replace('RPC_PORT', String(port)))

    const [command, args] = zebradCommand(config)
    // zebrad reads every ZEBRA_ variable as configuration, and stops on one it does not know.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ZEBRA_')))
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let log = ''
    child.stdout.on('data', (chunk) => (log += chunk))
    child.stderr.on('data', (chunk) => (log += chunk))
    let failure: string | undefined
    const exited = new Promise<void>((resolve) => {
      child.on('error', (error) => {
        failure = `Could not run ${command}: ${error.message}. Set ZEBRAD to the path of a zebrad binary.`
        resolve()
      })
      child.on('exit', (code) => {
        failure ??= `zebrad exited with code ${code}:\n${log.slice(-2000)}`
        resolve()
      })
    })

    const node = new Zebrad(`http://127.0.0.1:${port}`, async () => {
      await node.call('stop').catch(() => child.kill())
      await exited
      rmSync(dir, { recursive: true, force: true })
    })
    for (let tries = 0; ; tries++) {
      if (failure) throw new Error(failure)
      // zebrad answers other calls a moment before it has a first block to build on.
      const ready = await node.call('getblocktemplate').then(
        () => true,
        () => false,
      )
      if (ready) break
      if (tries > 200) {
        child.kill()
        throw new Error(`zebrad did not answer in time:\n${log.slice(-2000)}`)
      }
      await sleep(100)
    }
    await node.mine(COINBASE_MATURITY + 20, time)
    return node
  }

  stop(): Promise<void> {
    return this.stopProcess()
  }

  /** Mines blocks stamped `time`. Block times have to rise, so a run of blocks creeps a little past it. */
  async mine(count: number, time: number): Promise<void> {
    type Template = {
      version: number
      previousblockhash: string
      defaultroots: { merkleroot: string; blockcommitmentshash: string }
      transactions: { data: string }[]
      coinbasetxn: { data: string }
      mintime: number
      bits: string
    }
    for (let i = 0; i < count; i++) {
      const t = await this.call<Template>('getblocktemplate')
      const header = concatBytes(
        u32le(t.version),
        reversed(hexToBytes(t.previousblockhash)),
        reversed(hexToBytes(t.defaultroots.merkleroot)),
        reversed(hexToBytes(t.defaultroots.blockcommitmentshash)),
        u32le(Math.max(time, t.mintime)),
        reversed(hexToBytes(t.bits)),
        new Uint8Array(32),
        compactSize(1344),
        new Uint8Array(1344),
      )
      const transactions = [t.coinbasetxn, ...t.transactions].map((tx) => tx.data)
      const block = bytesToHex(header) + bytesToHex(compactSize(transactions.length)) + transactions.join('')
      const rejected = await this.call<string | null>('submitblock', block)
      if (rejected !== null) throw new Error(`zebrad refused the block: ${JSON.stringify(rejected)}`)
    }
  }

  /** Mines until nothing is waiting. Zebra may serve a block template from just before a transaction arrived. */
  async confirm(time: number): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await this.mine(1, time)
      if ((await this.call<string[]>('getrawmempool')).length === 0) return
    }
    throw new Error('Transactions are stuck in the Zcash mempool')
  }

  /** Moves the clock that time locks are measured against to `time`. */
  async warp(time: number): Promise<void> {
    await this.mine(MEDIAN_BLOCKS, time)
  }

  /** Sends freshly mined ZEC to an address. Unconfirmed until the next block. */
  async pay(to: string, value: bigint): Promise<string> {
    const { height, branchId } = await this.info()
    const coins = (await this.utxos(MINER_ADDRESS)).filter((u) => u.height + COINBASE_MATURITY <= height && !this.spent.has(u.txid))
    const inputs: typeof coins = []
    const total = () => inputs.reduce((sum, u) => sum + u.value, 0n)
    const build = (): Tx => ({
      branchId,
      lockTime: 0,
      expiryHeight: 0,
      inputs: inputs.map((u) => ({
        txid: u.txid,
        index: u.index,
        sequence: 0xffffffff,
        value: u.value,
        scriptPubKey: MINER_SCRIPT,
        scriptSig: p2pkhScriptSig(new Uint8Array(73), MINER_PUBKEY),
      })),
      outputs: [
        { value, script: addressToScript('test', to) },
        { value: 0n, script: MINER_SCRIPT },
      ],
    })
    let tx = build()
    while (total() < value + conventionalFee(tx)) {
      const next = coins.pop()
      if (!next) throw new Error('The miner has no spendable ZEC left')
      inputs.push(next)
      tx = build()
    }
    tx.outputs[1]!.value = total() - value - conventionalFee(tx)
    const signatures = tx.inputs.map((_, i) => signInput(tx, i, MINER_KEY))
    tx.inputs.forEach((input, i) => {
      input.scriptSig = p2pkhScriptSig(signatures[i]!, MINER_PUBKEY)
    })
    await this.broadcast(bytesToHex(serialize(tx)))
    for (const input of inputs) this.spent.add(input.txid)
    return txid(tx)
  }
}

/** ZEBRAD is a path to the binary. On Windows, `wsl:/path` runs a Linux binary in the default WSL distribution. */
function zebradCommand(config: string): [string, string[]] {
  const zebrad = process.env.ZEBRAD ?? 'zebrad'
  if (!zebrad.startsWith('wsl:')) return [zebrad, ['-c', config, 'start']]
  const mounted = config.replace(/^([A-Za-z]):/, (_, drive: string) => `/mnt/${drive.toLowerCase()}`).replaceAll('\\', '/')
  return ['wsl', ['-e', zebrad.slice(4), '-c', mounted, 'start']]
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('No free port'))))
    })
  })
}
