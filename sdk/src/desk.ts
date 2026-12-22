import { type ContractFunctionReturnType, hexToBytes, parseAbi } from 'viem'
import { encodeAddress, type ZcashNetwork } from './address.ts'
import { bytesToHex } from './bytes.ts'
import { type Escrow, hash160, redeemScript } from './script.ts'

export const deskAbi = parseAbi([
  'struct Terms { uint128 principal; uint128 interest; uint128 bond; uint64 collateral; uint32 setupTime; uint32 term; }',
  'struct Deadlines { uint32 drawBy; uint32 dueBy; uint32 releaseBy; uint32 seizeFrom; uint32 refundFrom; }',
  'struct Key { uint8 prefix; bytes32 x; }',
  'struct Loan { uint8 state; address lender; address borrower; Terms terms; Deadlines deadlines; bytes32 hashA; bytes32 hashB; Key borrowerKey; Key lenderKey; uint64 lenderKeyNonce; bytes32 a; bytes32 b; bytes32 fundingTxid; }',
  'constructor(address token, uint32 releaseWindow, uint32 safetyMargin, uint32 seizeWindow)',
  'function token() view returns (address)',
  'function releaseWindow() view returns (uint32)',
  'function safetyMargin() view returns (uint32)',
  'function seizeWindow() view returns (uint32)',
  'function loanCount() view returns (uint256)',
  'function getLoan(uint256 id) view returns (Loan)',
  'function getLoans(uint256 from, uint256 count) view returns (Loan[])',
  'function held(uint256 id) view returns (uint256)',
  'function redeemScript(uint256 id) view returns (bytes)',
  'function escrow(uint256 id) view returns (bytes20)',
  'function offer(Terms terms, bytes32 hashB, Key lenderKey, uint64 lenderKeyNonce, address onlyBorrower) returns (uint256)',
  'function cancel(uint256 id)',
  'function accept(uint256 id, bytes32 hashA, Key borrowerKey)',
  'function confirm(uint256 id, bytes32 fundingTxid)',
  'function draw(uint256 id, bytes32 a)',
  'function repay(uint256 id)',
  'function release(uint256 id, bytes32 b)',
  'function claimDefault(uint256 id)',
  'function claimFault(uint256 id)',
  'event Offered(uint256 indexed id, address indexed lender, address indexed onlyBorrower)',
  'event Cancelled(uint256 indexed id)',
  'event Accepted(uint256 indexed id, address indexed borrower, bytes20 escrow)',
  'event Confirmed(uint256 indexed id, bytes32 fundingTxid)',
  'event Drawn(uint256 indexed id, bytes32 a)',
  'event Repaid(uint256 indexed id)',
  'event Released(uint256 indexed id, bytes32 b, uint256 paid)',
  'event Defaulted(uint256 indexed id)',
  'event Faulted(uint256 indexed id, uint256 paid)',
  'error WrongState(uint8 state)',
  'error NotLender()',
  'error NotBorrower()',
  'error BadTerms()',
  'error BadKey()',
  'error BadSecret()',
  'error TooEarly(uint256 opensAt)',
  'error TooLate(uint256 closedAt)',
  'error SafeERC20FailedOperation(address token)',
])

export const tokenAbi = parseAbi([
  'constructor()',
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function mint(uint256 amount)',
  'function symbol() view returns (string)',
  'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',
  'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
])

export type Loan = ContractFunctionReturnType<typeof deskAbi, 'view', 'getLoan'>

/** Same order as PledgeDesk.State. */
export const LOAN_STATES = [
  'none',
  'open',
  'accepted',
  'confirmed',
  'drawn',
  'repaid',
  'released',
  'defaulted',
  'faulted',
  'cancelled',
] as const
export type LoanState = (typeof LOAN_STATES)[number]

export function loanState(loan: Loan): LoanState {
  const state = LOAN_STATES[loan.state]
  if (!state) throw new Error(`Unknown loan state ${loan.state}`)
  return state
}

/** A compressed public key in the form the contract stores. */
export function toContractKey(publicKey: Uint8Array): Loan['borrowerKey'] {
  if (publicKey.length !== 33) throw new Error('Keys must be compressed')
  return { prefix: publicKey[0]!, x: `0x${bytesToHex(publicKey.subarray(1))}` }
}

function fromContractKey(key: Loan['borrowerKey']): Uint8Array {
  return Uint8Array.of(key.prefix, ...hexToBytes(key.x))
}

/** The Zcash escrow of an accepted loan, rebuilt from its on-chain record. */
export function loanEscrow(loan: Loan): Escrow {
  if (loan.deadlines.drawBy === 0) throw new Error('Nobody has accepted this offer yet, so it has no escrow')
  return {
    hashA: hexToBytes(loan.hashA),
    hashB: hexToBytes(loan.hashB),
    borrowerKey: fromContractKey(loan.borrowerKey),
    lenderKey: fromContractKey(loan.lenderKey),
    seizeFrom: loan.deadlines.seizeFrom,
    refundFrom: loan.deadlines.refundFrom,
  }
}

export function escrowAddress(loan: Loan, network: ZcashNetwork): string {
  return encodeAddress(network, 'p2sh', hash160(redeemScript(loanEscrow(loan))))
}
