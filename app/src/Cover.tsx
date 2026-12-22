import type { Loan } from '../../sdk/src/desk.ts'
import { dollars, perZec } from './format.ts'

/**
 * The one judgement the protocol cannot make for a borrower. A lender who keeps the ZEC gives up the principal and the
 * bond, so that is what the ZEC is covered for.
 */
export function Cover({
  terms,
  price,
  lender,
}: {
  terms: Pick<Loan['terms'], 'principal' | 'bond' | 'collateral'>
  price: number | undefined
  lender?: boolean
}) {
  const limit = perZec(terms.principal + terms.bond, terms.collateral)
  const short = price !== undefined && price > limit
  const now = price === undefined ? '' : ` ZEC is about ${dollars(price)} now.`
  const whose = lender ? 'The borrower’s' : 'Your'
  return (
    <p class={`cover ${short ? 'bad' : ''}`}>
      <strong>
        {short ? 'Not fully covered. ' : ''}
        {whose} ZEC is covered up to {dollars(limit)} each.
      </strong>
      {now}{' '}
      {short
        ? lender
          ? 'A careful borrower will not accept this. Raise the bond or ask for less ZEC.'
          : 'Above the cover, a lender earns more by keeping your ZEC than by returning it.'
        : 'If it rises past the cover, a lender could profit from keeping it, so leave some headroom.'}
    </p>
  )
}
