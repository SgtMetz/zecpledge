import { createContext } from 'preact'
import { useContext } from 'preact/hooks'
import type { Desk, Wallet } from './bnb.ts'
import type { KeyRing } from './keys.ts'

export interface Session {
  desk: Desk
  wallet: Wallet | undefined
  keys: KeyRing | undefined
  /** Dollars per ZEC, for orientation only. Nothing in the protocol depends on it. */
  price: number | undefined
  /** Returns the key ring, asking for the unlock signature if needed. */
  unlock(): Promise<KeyRing>
  refresh(): Promise<void>
}

export const SessionContext = createContext<Session | undefined>(undefined)

export function useSession(): Session {
  const session = useContext(SessionContext)
  if (!session) throw new Error('No session')
  return session
}
