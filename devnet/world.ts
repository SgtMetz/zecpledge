import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  type Abi,
  type Account,
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  type Hex,
  hexToBytes,
  http,
} from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { bsc } from 'viem/chains'
import { deskAbi, tokenAbi } from '../sdk/src/desk.ts'
import { deriveLoanKeys, type LoanKeys, unlockMessage } from '../sdk/src/keys.ts'
import { freePort, Zebrad } from './zebrad.ts'

const DAY = 86400
export const WINDOWS = { release: 2 * DAY, safety: 1 * DAY, seize: 14 * DAY }

/** Anvil's published test accounts. Never use them on a public chain. */
const MNEMONIC = 'test test test test test test test test test test test junk'

export interface Party {
  account: Account
  /** Escrow keys, derived from a wallet signature exactly as the web app does it. */
  keys(role: 'borrower' | 'lender', nonce: bigint): LoanKeys
}

/** A BNB Chain node and a Zcash node with one clock between them. */
export class World {
  readonly zcash: Zebrad
  readonly bnb: ReturnType<typeof bnbClient>
  readonly desk: Address
  readonly token: Address
  readonly lender: Party
  readonly borrower: Party
  private readonly stopAnvil: () => Promise<void>

  private constructor(parts: Pick<World, 'zcash' | 'bnb' | 'desk' | 'token' | 'lender' | 'borrower'>, stopAnvil: () => Promise<void>) {
    this.zcash = parts.zcash
    this.bnb = parts.bnb
    this.desk = parts.desk
    this.token = parts.token
    this.lender = parts.lender
    this.borrower = parts.borrower
    this.stopAnvil = stopAnvil
  }

  static async start(options: { time: number; bnbPort?: number; zcashPort?: number; chainId?: number }): Promise<World> {
    const chainId = options.chainId ?? bsc.id
    const [anvil, zcash] = await Promise.allSettled([
      startAnvil(options.time, chainId, options.bnbPort ?? (await freePort())),
      Zebrad.start(options.time, options.zcashPort),
    ])
    if (anvil.status === 'rejected' || zcash.status === 'rejected') {
      if (anvil.status === 'fulfilled') await anvil.value.stop()
      if (zcash.status === 'fulfilled') await zcash.value.stop()
      throw anvil.status === 'rejected' ? anvil.reason : (zcash as PromiseRejectedResult).reason
    }
    const bnb = bnbClient(anvil.value.url, chainId)
    const [deployer, lender, borrower] = [0, 1, 2].map((addressIndex) => mnemonicToAccount(MNEMONIC, { addressIndex }))
    const deploy = async (name: string, abi: Abi, args: unknown[]): Promise<Address> => {
      const hash = await bnb.deployContract({ account: deployer!, chain: null, abi, bytecode: bytecode(name), args })
      const { contractAddress } = await bnb.waitForTransactionReceipt({ hash })
      if (!contractAddress) throw new Error(`${name} was not deployed`)
      return contractAddress
    }
    const token = await deploy('TestUSD', tokenAbi, [])
    const desk = await deploy('PledgeDesk', deskAbi, [token, WINDOWS.release, WINDOWS.safety, WINDOWS.seize])

    const party = async (account: ReturnType<typeof mnemonicToAccount>): Promise<Party> => {
      const signature = hexToBytes(await account.signMessage({ message: unlockMessage(chainId, desk) }))
      return { account, keys: (role, nonce) => deriveLoanKeys(signature, role, nonce) }
    }
    return new World(
      { zcash: zcash.value, bnb, desk, token, lender: await party(lender!), borrower: await party(borrower!) },
      anvil.value.stop,
    )
  }

  async stop(): Promise<void> {
    await Promise.all([this.stopAnvil(), this.zcash.stop()])
  }

  async now(): Promise<number> {
    return Number((await this.bnb.getBlock()).timestamp)
  }

  /** Moves both chains to `time`. */
  async warp(time: number): Promise<void> {
    await this.bnb.setNextBlockTimestamp({ timestamp: BigInt(time) })
    await Promise.all([this.bnb.mine({ blocks: 1 }), this.zcash.warp(time)])
  }

  /** Sends a contract call and waits for it. Throws the contract's own error if it would revert. */
  async write(party: Party, address: Address, abi: Abi, functionName: string, args: unknown[]): Promise<void> {
    const { request } = await this.bnb.simulateContract({ account: party.account, address, abi, functionName, args })
    const receipt = await this.bnb.waitForTransactionReceipt({ hash: await this.bnb.writeContract(request) })
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted`)
  }

  balance(party: Party | Address): Promise<bigint> {
    const account = typeof party === 'string' ? party : party.account.address
    return this.bnb.readContract({ address: this.token, abi: tokenAbi, functionName: 'balanceOf', args: [account] })
  }
}

function bnbClient(url: string, chainId: number) {
  const chain = { ...bsc, id: chainId, rpcUrls: { default: { http: [url] } }, contracts: undefined }
  const transport = http(url)
  const options = { chain, transport, pollingInterval: 20, cacheTime: 0 } as const
  const wallet = createWalletClient(options)
  const test = createTestClient({ ...options, mode: 'anvil' })
  return Object.assign(createPublicClient(options), {
    writeContract: wallet.writeContract,
    deployContract: wallet.deployContract,
    setNextBlockTimestamp: test.setNextBlockTimestamp,
    mine: test.mine,
  })
}

function bytecode(contract: string): Hex {
  const path = new URL(`../contracts/out/${contract}.sol/${contract}.json`, import.meta.url)
  let artifact: string
  try {
    artifact = readFileSync(path, 'utf8')
  } catch {
    throw new Error('Contracts are not compiled. Run: npm run build:contracts')
  }
  return JSON.parse(artifact).bytecode.object
}

/** ANVIL is a path to the binary, if it is not on the PATH. */
async function startAnvil(time: number, chainId: number, port: number): Promise<{ url: string; stop: () => Promise<void> }> {
  const command = process.env.ANVIL ?? 'anvil'
  const args = ['--port', String(port), '--timestamp', String(time), '--chain-id', String(chainId), '--slots-in-an-epoch', '1', '--quiet']
  const child = spawn(command, args, { stdio: 'ignore' })
  let failure: string | undefined
  const exited = new Promise<void>((resolve) => {
    child.on('error', (error) => {
      failure = `Could not run ${command}: ${error.message}. Install Foundry, or set ANVIL to the path of an anvil binary.`
      resolve()
    })
    child.on('exit', (code) => {
      failure ??= `anvil exited with code ${code}`
      resolve()
    })
  })
  const url = `http://127.0.0.1:${port}`
  const probe = createPublicClient({ transport: http(url, { retryCount: 0 }) })
  for (let tries = 0; ; tries++) {
    if (failure) throw new Error(failure)
    if (
      await probe.getChainId().then(
        () => true,
        () => false,
      )
    )
      break
    if (tries > 200) {
      child.kill()
      throw new Error('anvil did not answer in time')
    }
    await sleep(50)
  }
  return {
    url,
    stop: async () => {
      child.kill()
      await exited
    },
  }
}
