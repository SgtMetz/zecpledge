import { getNoirWallet } from '@noir-wallet/sdk'
import { formatUnits, hexToBytes } from 'viem'
import { encodeAddress } from '../../sdk/src/address.ts'
import { bytesToHex } from '../../sdk/src/bytes.ts'
import { escrowAddress, type Loan, loanEscrow } from '../../sdk/src/desk.ts'
import type { LoanKeys } from '../../sdk/src/keys.ts'
import { hash160, type Path } from '../../sdk/src/script.ts'
import { type SignedTx, spendEscrow, type Utxo, worthSpending } from '../../sdk/src/spend.ts'

import { config } from './config.ts'
import { ZEC_DECIMALS } from './format.ts'
import type { Collateral } from './steps.ts'

export interface EscrowView extends Collateral {
  utxos: Utxo[]
  /** Blocks on top of the newest payment that counts towards the collateral. */
  confirmations: number
}

export async function readEscrow(loan: Loan): Promise<EscrowView> {
  const [{ height }, utxos] = await Promise.all([config.zcash.info(), config.zcash.utxos(escrowAddress(loan, config.zcashNetwork))])
  return summarize(utxos, height, config.confirmations)
}

export function summarize(all: Utxo[], height: number, needed: number): EscrowView {
  const utxos = all.filter(worthSpending)
  const depth = (u: Utxo) => (u.height > 0 ? Math.max(0, height - u.height + 1) : 0)
  const sum = (list: Utxo[]) => list.reduce((total, u) => total + u.value, 0n)
  return {
    utxos,
    total: sum(utxos),
    settled: sum(utxos.filter((u) => depth(u) >= needed)),
    confirmations: utxos.length ? Math.min(...utxos.map(depth)) : 0,
  }
}

/** Zcash transactions sent from this browser, so that a reload does not invite somebody to pay twice. */
export const sentTx = {
  // hashB is unique to a loan, whatever chain or desk it is on.
  get: (kind: 'paid' | 'taken', loan: Loan): string | undefined => localStorage.getItem(`zecpledge:${kind}:${loan.hashB}`) ?? undefined,
  set: (kind: 'paid' | 'taken', loan: Loan, txid: string): void => localStorage.setItem(`zecpledge:${kind}:${loan.hashB}`, txid),
}

/** Moves the collateral out of escrow with this loan's key. */
export async function takeCollateral(loan: Loan, keys: LoanKeys, path: Path, to: string): Promise<SignedTx> {
  const [{ branchId }, { utxos }] = await Promise.all([config.zcash.info(), readEscrow(loan)])
  const signed = spendEscrow({
    escrow: loanEscrow(loan),
    path,
    privateKey: keys.privateKey,
    utxos,
    to,
    network: config.zcashNetwork,
    branchId,
  })
  await config.zcash.broadcast(signed.hex)
  sentTx.set('taken', loan, signed.txid)
  return signed
}

/** Whether this wallet's keys are the ones the loan was made with. */
export function ownsKeys(loan: Loan, role: 'borrower' | 'lender', keys: LoanKeys): boolean {
  const key = role === 'borrower' ? loan.borrowerKey : loan.lenderKey
  const hash = role === 'borrower' ? loan.hashA : loan.hashB
  return (
    bytesToHex(keys.publicKey) === bytesToHex(Uint8Array.of(key.prefix, ...hexToBytes(key.x))) &&
    `0x${bytesToHex(keys.secretHash)}` === hash
  )
}

/** An address the loan key itself controls. Only useful on the devnet, where there is no Zcash wallet. */
export function demoAddress(keys: LoanKeys): string {
  return encodeAddress(config.zcashNetwork, 'p2pkh', hash160(keys.publicKey))
}

export const noirInstalled = () => getNoirWallet() !== null

function noir() {
  const wallet = getNoirWallet()
  if (!wallet) throw new Error('Noir Wallet is not installed')
  return wallet.zcash
}

/** Pays the escrow from the wallet's shielded balance, so the borrower's Zcash history stays private. */
export async function payWithNoir(to: string, zats: bigint): Promise<string> {
  const zcash = noir()
  await zcash.connect()
  return zcash.sendTransaction({ to, amount: formatUnits(zats, ZEC_DECIMALS), fundingSource: 'shielded' })
}

export async function noirAddress(): Promise<string> {
  return (await noir().connect()).transparent
}

export async function shieldWithNoir(): Promise<string> {
  const zcash = noir()
  await zcash.connect()
  return zcash.shieldFunds({ fundingSource: 'transparent' })
}
