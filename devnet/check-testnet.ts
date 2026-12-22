import { createPublicClient, http, isAddress } from 'viem'
import { bscTestnet } from 'viem/chains'
import { deskAbi } from '../sdk/src/desk.ts'
import { LightwalletdClient } from '../sdk/src/zcash.ts'

/** Read-only: do the public endpoints the web app uses answer, and is VITE_DESK a desk? */

const bnbUrl = process.env.VITE_BNB_URL ?? 'https://bsc-testnet-rpc.publicnode.com'
const zcashUrl = process.env.VITE_ZCASH_URL ?? 'https://testnet.lwd.zfnd.org'
const desk = process.env.VITE_DESK

const bnb = createPublicClient({ chain: bscTestnet, transport: http(bnbUrl) })
const [chainId, latest, final, zcash] = await Promise.all([
  bnb.getChainId(),
  bnb.getBlock(),
  bnb.getBlock({ blockTag: 'finalized' }),
  new LightwalletdClient(zcashUrl).info(),
])
if (chainId !== bscTestnet.id) throw new Error(`${bnbUrl} is chain ${chainId}, not BSC testnet`)
console.log(`BSC testnet    block ${latest.number}, final ${final.number}`)
console.log(`Zcash testnet  block ${zcash.height}, consensus branch ${zcash.branchId.toString(16)}`)

if (desk === undefined) {
  console.log('PledgeDesk     VITE_DESK is not set')
} else {
  if (!isAddress(desk)) throw new Error('VITE_DESK is not an address')
  if (!(await bnb.getCode({ address: desk }))) throw new Error(`There is no contract at ${desk} on BSC testnet`)
  const loans = await bnb.readContract({ address: desk, abi: deskAbi, functionName: 'loanCount' })
  console.log(`PledgeDesk     ${desk}, ${loans} loans`)
}
