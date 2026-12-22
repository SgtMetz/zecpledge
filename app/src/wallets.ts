import type { Address, EIP1193Provider } from 'viem'
import { connect, makeWallet, type Wallet } from './bnb.ts'
import { config } from './config.ts'

export interface WalletOption {
  name: string
  icon?: string
  connect(): Promise<Wallet>
}

interface Announcement extends Event {
  detail: { info: { uuid: string; name: string; icon: string; rdns: string }; provider: EIP1193Provider }
}

/** Finds browser wallets with EIP-6963, which Noir Wallet, MetaMask and others announce themselves through. */
export function discoverWallets(found: (options: WalletOption[]) => void): () => void {
  const options = new Map<string, WalletOption>()
  const add = (event: Event) => {
    const { info, provider } = (event as Announcement).detail
    options.set(info.uuid, { name: info.name, icon: info.icon, connect: () => connect(provider) })
    found([...options.values()].sort((a, b) => Number(isNoir(b)) - Number(isNoir(a))))
  }
  window.addEventListener('eip6963:announceProvider', add)
  window.dispatchEvent(new Event('eip6963:requestProvider'))
  return () => window.removeEventListener('eip6963:announceProvider', add)
}

const isNoir = (option: WalletOption) => /noir/i.test(option.name)

/** The devnet's node holds two funded accounts and signs for them, so a loan can be tried without any wallet. */
export function demoWallets(): WalletOption[] {
  return ['Demo lender', 'Demo borrower'].map((name, i) => ({
    name,
    connect: async () => {
      let id = 0
      const provider = {
        request: async ({ method, params }: { method: string; params?: unknown }) => {
          const body = JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: params ?? [] })
          const response = await fetch(config.bnbUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
          const { result, error } = await response.json()
          if (error) throw Object.assign(new Error(error.message), { code: error.code, data: error.data })
          return result
        },
      } as unknown as EIP1193Provider
      const accounts = (await provider.request({ method: 'eth_accounts' })) as Address[]
      return makeWallet(provider, accounts[i + 1]!)
    },
  }))
}
