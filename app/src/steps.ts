import { type Loan, type LoanState, loanState } from '../../sdk/src/desk.ts'

export type Role = 'lender' | 'borrower' | 'visitor'

export type Action =
  | 'accept'
  | 'cancel'
  | 'fund'
  | 'confirm'
  | 'draw'
  | 'repay'
  | 'release'
  | 'claimDefault'
  | 'claimFault'
  | 'collect' // take the ZEC with b
  | 'refund' // take the ZEC after refundFrom
  | 'seize' // take the ZEC with a

/** Zatoshis at the escrow address: buried deep enough to rely on, and in total. */
export interface Collateral {
  settled: bigint
  total: bigint
}

export interface Step {
  title: string
  body: string
  /** What the viewer can do now, most useful first. */
  actions: Action[]
  /** When this step closes. */
  until?: number
  /** Missing `until` costs the viewer money. */
  urgent: boolean
}

const HOUR = 3600
/** Locking ZEC later than this leaves too little time for it to confirm and for the lender to answer. */
export const FUND_CUTOFF = 2 * HOUR
/** Drawing reveals a, so a transaction that misses the deadline would give the secret away for nothing. */
export const SIGN_CUTOFF = 10 * 60

/** Nothing left to do on BNB Chain. The ZEC may still have to be collected. */
export const CLOSED: ReadonlySet<LoanState> = new Set<LoanState>(['released', 'defaulted', 'faulted', 'cancelled'])

const NO_SECRET = /^0x0*$/

/**
 * What a loan needs next, for whoever is looking at it.
 * `borrower` on an open offer means somebody who may accept it.
 */
export function nextStep(loan: Loan, role: Role, now: number, collateral: Collateral): Step {
  const { drawBy, dueBy, releaseBy, seizeFrom, refundFrom } = loan.deadlines
  const enough = collateral.total >= loan.terms.collateral
  const settled = collateral.settled >= loan.terms.collateral
  const locked = collateral.total > 0n
  const drawn = !NO_SECRET.test(loan.a)

  const step = (title: string, body: string, actions: Action[] = [], until?: number, urgent = false): Step => {
    const open = until !== undefined && until >= now
    return { title, body, actions, urgent: urgent && open, ...(open ? { until } : {}) }
  }
  const borrowerWins = () =>
    step('The lender missed the deadline', 'Everything held on BNB Chain for this loan is yours, including the lender’s bond.', [
      'claimFault',
    ])
  const lenderLoses = () => {
    if (drawn && locked && now > seizeFrom) return seize()
    const tail = drawn ? 'You can take the ZEC once its time lock opens.' : 'The ZEC goes back to the borrower.'
    return step('You missed the deadline', `The borrower can now claim everything held on BNB Chain. ${tail}`)
  }
  const seize = () =>
    step(
      'Take the ZEC',
      'The time lock has opened, so your key can move the collateral. After the deadline the borrower’s key can move it too.',
      ['seize'],
      refundFrom,
      true,
    )

  switch (loanState(loan)) {
    case 'open':
      if (role === 'lender') return step('Waiting for a borrower', 'You can withdraw this offer until somebody accepts it.', ['cancel'])
      if (role === 'borrower')
        return step(
          'Take this offer',
          'Accepting is free. It fixes every deadline and creates the Zcash address your ZEC will be locked in.',
          ['accept'],
        )
      return step('Open offer', 'Connect a wallet to borrow, unless the lender reserved it for someone else.')

    case 'accepted':
      if (role === 'borrower') {
        if (now <= drawBy) {
          if (settled) return step('Your ZEC is locked', 'The lender confirms it next, then you can draw the dollars.', [], drawBy)
          if (enough)
            return step('Your ZEC is on its way', 'It needs a few more Zcash blocks before the lender can rely on it.', [], drawBy)
          if (now <= drawBy - FUND_CUTOFF)
            return step(
              'Lock your ZEC',
              locked
                ? 'Part of the collateral has arrived. Send the rest to the same address.'
                : 'Send the collateral to the escrow address. Only you or the lender can ever move it, under the rules on this page.',
              ['fund'],
              drawBy - FUND_CUTOFF,
            )
        }
        if (!locked) return step('Too late to lock ZEC for this loan', 'Do not send any now. You owe nothing.')
        if (now > refundFrom) return reclaim()
        return step(
          'Waiting for the lender to free your ZEC',
          'The loan did not start in time and you owe nothing. The lender has to free your ZEC to get their own money back. If they never do, your key can take it once the last time lock opens.',
          [],
          refundFrom,
        )
      }
      if (role === 'lender') {
        if (now > drawBy)
          return step('Take your money back', 'The loan did not start in time. Withdrawing also frees any ZEC the borrower locked.', [
            'release',
          ])
        if (settled)
          return step(
            'The ZEC is locked',
            'Confirm to let the borrower draw. If you back out instead, your money returns to you and the ZEC to the borrower.',
            ['confirm', 'release'],
            drawBy,
          )
        return step(
          enough ? 'The ZEC is confirming on Zcash' : 'Waiting for the borrower to lock ZEC',
          'You can back out at any time until you confirm the ZEC.',
          ['release'],
          drawBy,
        )
      }
      return watching(locked ? 'ZEC locked, waiting for the lender' : 'Waiting for the ZEC')

    case 'confirmed':
      if (now > releaseBy)
        return role === 'borrower' ? borrowerWins() : role === 'lender' ? lenderLoses() : watching('Lender missed the deadline')
      if (role === 'borrower') {
        if (now <= drawBy - SIGN_CUTOFF)
          return step(
            'Your dollars are ready',
            'Draw them now. From then on you have until the due date to repay.',
            ['draw'],
            drawBy - SIGN_CUTOFF,
          )
        return step(
          'The time to draw has passed',
          'You owe nothing. The lender gives up the key to your ZEC to get their own money back.',
          [],
          releaseBy,
        )
      }
      if (role === 'lender') {
        if (now > drawBy)
          return step(
            'Take your money back',
            'The borrower did not draw in time. Withdrawing also frees their ZEC.',
            ['release'],
            releaseBy,
            true,
          )
        return step('Waiting for the borrower to draw', 'If they do not, you can withdraw your deposit afterwards.', [], drawBy)
      }
      return watching('Ready for the borrower to draw')

    case 'drawn':
      if (role === 'borrower') {
        if (now <= dueBy)
          return step(
            'Repay to get your ZEC back',
            'If you miss the due date you keep the dollars and lose all of the ZEC.',
            ['repay'],
            dueBy,
            true,
          )
        if (locked && now > refundFrom) return reclaim()
        return step('The due date has passed', 'You keep the dollars. The lender can take the ZEC once its time lock opens.')
      }
      if (role === 'lender') {
        if (now <= dueBy) return step('Waiting for repayment', 'If the borrower misses the due date, the ZEC is yours.', [], dueBy)
        return step('The borrower did not repay', 'Take back your bond now. The ZEC follows when its time lock opens.', ['claimDefault'])
      }
      return watching('Loan running')

    case 'repaid':
      if (role === 'lender') {
        if (now > releaseBy) return lenderLoses()
        return step(
          'You have been repaid',
          'Collect your money. That reveals the key the borrower needs, so their ZEC is freed in the same step.',
          ['release'],
          releaseBy,
          true,
        )
      }
      if (role === 'borrower') {
        if (now > releaseBy) return borrowerWins()
        return step(
          'Repaid. Waiting for the lender to collect',
          'Collecting frees your ZEC. Check back when their time is up at the latest: you then have a day to take it out. If they never collect, you get this money back and their bond.',
          [],
          releaseBy,
        )
      }
      return watching('Repaid, waiting for the lender to collect')

    case 'released':
      if (role === 'borrower' && locked)
        return drawn
          ? step(
              'Take your ZEC back',
              'The lender has been paid and the key is public. Collect before the deadline: after it, the lender could take the ZEC too.',
              ['collect'],
              seizeFrom,
              true,
            )
          : step('Take your ZEC back', 'The lender gave up the key, so nothing stands in your way.', ['collect'])
      if (role === 'lender') return step('Closed', 'Your money is back in your wallet.')
      if (role === 'borrower')
        return step('Closed', drawn ? 'You repaid, and your ZEC has left the escrow.' : 'You owe nothing, and no ZEC is locked.')
      return watching('Closed')

    case 'defaulted':
      if (role === 'lender') {
        if (!locked) return step('Closed', 'The ZEC has left the escrow.')
        if (now > seizeFrom) return seize()
        return step('The ZEC will be yours', 'It can be moved as soon as its time lock opens.')
      }
      if (role === 'borrower' && locked && now > refundFrom) return reclaim()
      return watching('Defaulted: the borrower kept the dollars, the lender takes the ZEC')

    case 'faulted':
      if (role === 'lender' && drawn && locked && now > seizeFrom) return seize()
      if (role === 'borrower' && locked) {
        if (now > refundFrom) return reclaim()
        return step(
          'Your ZEC unlocks on its own',
          drawn
            ? 'Until then the lender may still take it, having paid for it with everything you just claimed.'
            : 'Nobody else can move it. Come back when the time lock opens.',
        )
      }
      return watching('Closed: the lender missed the deadline and the borrower was paid')

    case 'cancelled':
      return watching('Offer withdrawn')
    case 'none':
      return watching('There is no such loan')
  }

  function watching(title: string): Step {
    return step(title, '')
  }
  function reclaim(): Step {
    return step('Take your ZEC back', 'The final time lock has opened and the ZEC is still there. Your key can move it.', ['refund'])
  }
}
