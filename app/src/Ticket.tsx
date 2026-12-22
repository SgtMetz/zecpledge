import { loanState } from '../../sdk/src/desk.ts'
import type { NumberedLoan } from './bnb.ts'
import { usd, zec } from './format.ts'

const STAMP: Record<string, string> = {
  open: 'Open offer',
  accepted: 'Accepted',
  confirmed: 'ZEC locked',
  drawn: 'Running',
  repaid: 'Repaid',
  released: 'Settled',
  defaulted: 'Defaulted',
  faulted: 'Lender missed',
  cancelled: 'Withdrawn',
}

/** A loan as a two-part pledge ticket: the money on BNB Chain, the ZEC on Zcash. */
export function Ticket({ loan, note, link }: { loan: NumberedLoan; note?: string | undefined; link?: boolean }) {
  const { principal, interest, collateral, term } = loan.terms
  const state = loanState(loan)
  const body = (
    <>
      <span class="half money">
        <span class="chain">BNB Chain</span>
        <span class="figure">{usd(principal)}</span>
        <span class="fine">
          repay {usd(principal + interest)} within {Math.round(term / 86400)} days
        </span>
      </span>
      <span class="half coins">
        <span class="chain">Zcash</span>
        <span class="figure">{zec(collateral)}</span>
        <span class="fine">{note ?? 'locked in escrow, never bridged'}</span>
      </span>
      <span class={`stamp ${state}`}>
        No. {String(loan.id)} · {STAMP[state]}
      </span>
    </>
  )
  return link ? (
    <a class="ticket" href={`#/loan/${loan.id}`}>
      {body}
    </a>
  ) : (
    <div class="ticket">{body}</div>
  )
}
