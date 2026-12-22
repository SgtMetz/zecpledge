import type { Address, Chain } from 'viem'
import { bscTestnet } from 'viem/chains'
import type { ZcashNetwork } from '../../sdk/src/address.ts'
import { LightwalletdClient, type ZcashClient, ZebraClient } from '../../sdk/src/zcash.ts'

/** What `npm run devnet` hands to the page. */
export interface DevnetConfig {
  chainId: number
  desk: Address
}

export interface Config {
  name: string
  chain: Chain
  bnbUrl: string
  /** Missing until the contracts are deployed and VITE_DESK is set. */
  desk: Address | undefined
  zcash: ZcashClient
  zcashNetwork: ZcashNetwork
  /** Zcash blocks on top of the funding before the lender should rely on it. */
  confirmations: number
  pollMs: number
  /** The token has a free mint. */
  testMoney: boolean
  devnet: boolean
  zcashTxUrl?: (txid: string) => string
}

function devnet({ chainId, desk }: DevnetConfig): Config {
  const bnbUrl = `${location.origin}/devnet/bnb`
  return {
    name: 'Local devnet',
    chain: {
      id: chainId,
      name: 'ZecPledge devnet',
      nativeCurrency: bscTestnet.nativeCurrency,
      rpcUrls: { default: { http: [bnbUrl] } },
    },
    bnbUrl,
    desk,
    zcash: new ZebraClient(`${location.origin}/devnet/zcash`),
    zcashNetwork: 'test',
    confirmations: 2,
    pollMs: 1000,
    testMoney: true,
    devnet: true,
  }
}

function testnet(): Config {
  return {
    name: 'BSC testnet + Zcash testnet',
    chain: bscTestnet,
    bnbUrl: import.meta.env.VITE_BNB_URL ?? 'https://bsc-testnet-rpc.publicnode.com',
    desk: import.meta.env.VITE_DESK as Address | undefined,
    zcash: new LightwalletdClient(import.meta.env.VITE_ZCASH_URL ?? 'https://testnet.lwd.zfnd.org'),
    zcashNetwork: 'test',
    confirmations: 3,
    pollMs: 4000,
    testMoney: true,
    devnet: false,
    zcashTxUrl: (txid) => `https://testnet.cipherscan.app/tx/${txid}`,
  }
}

export const config: Config = import.meta.env.VITE_DEVNET ? devnet(JSON.parse(import.meta.env.VITE_DEVNET)) : testnet()
