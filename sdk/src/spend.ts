import { addressToScript, type ZcashNetwork } from './address.ts'
import { bytesToHex } from './bytes.ts'
import { type Escrow, hash160, type Path, p2shScript, redeemScript, scriptSig } from './script.ts'
import { conventionalFee, serialize, signInput, type Tx, txid } from './tx.ts'

export interface Utxo {
  txid: string
  index: number
  value: bigint
  /** 0 while unmined. */
  height: number
}

export interface SignedTx {
  txid: string
  hex: string
  fee: bigint
  sent: bigint
}

/** Longest DER signature with its sighash byte. Fees are set before signing, so size for the worst case. */
const MAX_SIGNATURE = new Uint8Array(73)
/** Any non-final sequence enables OP_CHECKLOCKTIMEVERIFY. */
const SEQUENCE = 0xfffffffe

/** Anyone can send to the escrow. Outputs worth less than the fee for spending them would only shrink the payout. */
const DUST = 20_000n
export const worthSpending = (utxo: Utxo): boolean => utxo.value > DUST
/** Keeps the transaction well inside the size nodes relay, however many outputs somebody sent. */
const MAX_INPUTS = 200

/** Spends the outputs at the escrow address to `to`, a transparent address. */
export function spendEscrow(options: {
  escrow: Escrow
  path: Path
  privateKey: Uint8Array
  utxos: Utxo[]
  to: string
  network: ZcashNetwork
  branchId: number
  expiryHeight?: number
}): SignedTx {
  const { escrow, path, privateKey, to, network, branchId, expiryHeight = 0 } = options
  const utxos = options.utxos
    .filter(worthSpending)
    .sort((x, y) => (x.value < y.value ? 1 : -1))
    .slice(0, MAX_INPUTS)
  if (utxos.length === 0) throw new Error('Nothing to spend: the escrow is empty, or holds only dust')

  const redeem = redeemScript(escrow)
  const scriptPubKey = p2shScript(hash160(redeem))
  const lockTime = path.kind === 'defaulted' ? escrow.seizeFrom : path.kind === 'undrawn' ? escrow.refundFrom : 0
  const total = utxos.reduce((sum, u) => sum + u.value, 0n)
  const tx: Tx = {
    branchId,
    lockTime,
    expiryHeight,
    inputs: utxos.map((u) => ({
      txid: u.txid,
      index: u.index,
      sequence: SEQUENCE,
      value: u.value,
      scriptPubKey,
      scriptSig: scriptSig(path, MAX_SIGNATURE, redeem),
    })),
    outputs: [{ value: total, script: addressToScript(network, to) }],
  }
  const fee = conventionalFee(tx)
  tx.outputs[0]!.value = total - fee

  const signatures = tx.inputs.map((_, i) => signInput(tx, i, privateKey))
  tx.inputs.forEach((input, i) => {
    input.scriptSig = scriptSig(path, signatures[i]!, redeem)
  })
  return { txid: txid(tx), hex: bytesToHex(serialize(tx)), fee, sent: total - fee }
}
