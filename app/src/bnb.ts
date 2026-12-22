import {
  type Abi,
  type Account,
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  custom,
  type EIP1193Provider,
  type Hex,
  http,
  UserRejectedRequestError,
} from 'viem'
import { deskAbi, type Loan, tokenAbi } from '../../sdk/src/desk.ts'
import { config } from './config.ts'

export const bnb = createPublicClient({ chain: config.chain, transport: http(config.bnbUrl), pollingInterval: 700 })

export interface NumberedLoan extends Loan {
  id: bigint
}

export interface Desk {
  /** Time of the last final block. */
  now: number
  token: Address
  loans: NumberedLoan[]
  windows: { release: number; safety: number; seize: number }
}

const PAGE = 100n

/**
 * Everything the page shows from BNB Chain, as of the last final block. People move ZEC and publish secrets because of
 * what it says, so it must not be undone by a reorg.
 */
export async function readDesk(address: Address): Promise<Desk> {
  const { number, timestamp } = await bnb.getBlock({ blockTag: 'finalized' })
  const read = { address, abi: deskAbi, blockNumber: number } as const
  const [count, token, release, safety, seize] = await Promise.all([
    bnb.readContract({ ...read, functionName: 'loanCount' }),
    bnb.readContract({ ...read, functionName: 'token' }),
    bnb.readContract({ ...read, functionName: 'releaseWindow' }),
    bnb.readContract({ ...read, functionName: 'safetyMargin' }),
    bnb.readContract({ ...read, functionName: 'seizeWindow' }),
  ])
  const starts = Array.from({ length: Number((count + PAGE - 1n) / PAGE) }, (_, i) => BigInt(i) * PAGE + 1n)
  const pages = await Promise.all(starts.map((from) => bnb.readContract({ ...read, functionName: 'getLoans', args: [from, PAGE] })))
  return {
    now: Number(timestamp),
    token,
    loans: pages.flat().map((loan, i) => ({ ...loan, id: BigInt(i + 1) })),
    windows: { release, safety, seize },
  }
}

export interface Wallet {
  address: Address
  sign(message: string): Promise<Hex>
  /** Sends a contract call and waits until it is final, so that the page shows its effect. */
  call(address: Address, abi: Abi, functionName: string, args: readonly unknown[]): Promise<void>
  /** Approves exactly `amount`, if the current allowance is short. */
  allow(token: Address, amount: bigint): Promise<void>
}

export function makeWallet(provider: EIP1193Provider, account: Address | Account): Wallet {
  const client = createWalletClient({ account, chain: config.chain, transport: custom(provider) })
  const address = client.account.address
  const send = async (to: Address, abi: Abi, functionName: string, args: readonly unknown[]): Promise<bigint> => {
    // Simulating first shows the contract's own error before the wallet asks for anything.
    const { request } = await bnb.simulateContract({ account: address, address: to, abi, functionName, args })
    const hash = await client.writeContract({ ...request, account: client.account })
    const receipt = await bnb.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error('The transaction failed on BNB Chain')
    return receipt.blockNumber
  }
  return {
    address,
    sign: (message) => client.signMessage({ message }),
    async call(...args) {
      const block = await send(...args)
      while ((await bnb.getBlock({ blockTag: 'finalized' })).number < block) {
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    },
    async allow(token, amount) {
      const desk = config.desk!
      const allowance = await bnb.readContract({ address: token, abi: tokenAbi, functionName: 'allowance', args: [address, desk] })
      if (allowance < amount) await send(token, tokenAbi, 'approve', [desk, amount])
    },
  }
}

/** Asks a browser wallet for an account on the right network. */
export async function connect(provider: EIP1193Provider): Promise<Wallet> {
  const [account] = await provider.request({ method: 'eth_requestAccounts' })
  if (!account) throw new Error('The wallet did not share an account')
  const client = createWalletClient({ chain: config.chain, transport: custom(provider) })
  if ((await client.getChainId()) !== config.chain.id) {
    try {
      await client.switchChain({ id: config.chain.id })
    } catch (error) {
      if (isRejection(error)) throw error
      await client.addChain({ chain: config.chain })
      await client.switchChain({ id: config.chain.id })
    }
  }
  return makeWallet(provider, account)
}

function isRejection(error: unknown): boolean {
  return error instanceof BaseError && error.walk((e) => e instanceof UserRejectedRequestError) !== null
}

const REVERTS: Record<string, string> = {
  WrongState: 'This loan has moved on. The page will catch up in a moment.',
  NotLender: 'Only the lender can do this.',
  NotBorrower: 'This offer is for a different borrower.',
  BadTerms: 'The contract does not accept these terms.',
  BadSecret: 'This wallet’s key does not match the loan.',
  TooEarly: 'It is too early for this step.',
  TooLate: 'The deadline for this step has passed.',
  ERC20InsufficientBalance: 'You do not have enough dollars in this wallet.',
}

export function explain(error: unknown): string {
  if (isRejection(error) || (error as { code?: number } | null)?.code === 4001) return 'You declined the request in your wallet.'
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) return REVERTS[revert.data?.errorName ?? ''] ?? revert.shortMessage
    return error.shortMessage
  }
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('locked until after')) return 'Zcash’s clock runs a few minutes behind. Try again shortly.'
  return message
}
