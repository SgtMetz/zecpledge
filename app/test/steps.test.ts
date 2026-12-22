import { describe, expect, it } from 'vitest'
import { LOAN_STATES, type Loan, type LoanState } from '../../sdk/src/desk.ts'
import { type Action, type Collateral, FUND_CUTOFF, nextStep, type Role, SIGN_CUTOFF } from '../src/steps.ts'

const HOUR = 3600
const DAY = 24 * HOUR
const d = { drawBy: 10 * DAY, dueBy: 40 * DAY, releaseBy: 42 * DAY, seizeFrom: 43 * DAY, refundFrom: 57 * DAY }
const ZERO = `0x${'00'.repeat(32)}` as const
const SECRET = `0x${'11'.repeat(32)}` as const
const LOCKED = 100n

const none: Collateral = { settled: 0n, total: 0n }
const pending: Collateral = { settled: 0n, total: LOCKED }
const locked: Collateral = { settled: LOCKED, total: LOCKED }

function loan(state: LoanState, extra: Partial<Loan> = {}): Loan {
  const drawn = ['drawn', 'repaid', 'defaulted'].includes(state)
  return {
    state: LOAN_STATES.indexOf(state),
    lender: '0x1111111111111111111111111111111111111111',
    borrower: '0x2222222222222222222222222222222222222222',
    terms: { principal: 300n, interest: 6n, bond: 60n, collateral: LOCKED, setupTime: 10 * DAY, term: 30 * DAY },
    deadlines: state === 'open' ? { drawBy: 0, dueBy: 0, releaseBy: 0, seizeFrom: 0, refundFrom: 0 } : d,
    hashA: ZERO,
    hashB: ZERO,
    borrowerKey: { prefix: 2, x: ZERO },
    lenderKey: { prefix: 2, x: ZERO },
    lenderKeyNonce: 1n,
    a: drawn ? SECRET : ZERO,
    b: state === 'released' ? SECRET : ZERO,
    fundingTxid: ZERO,
    ...extra,
  }
}

const actions = (state: LoanState, role: Role, now: number, coins = locked, extra?: Partial<Loan>): Action[] =>
  nextStep(loan(state, extra), role, now, coins).actions

describe('nextStep', () => {
  // state, role, time, collateral, what the page must offer
  const table: [LoanState, Role, number, Collateral, Action[]][] = [
    ['open', 'lender', 0, none, ['cancel']],
    ['open', 'borrower', 0, none, ['accept']],
    ['open', 'visitor', 0, none, []],

    ['accepted', 'borrower', DAY, none, ['fund']],
    ['accepted', 'borrower', DAY, pending, []],
    ['accepted', 'borrower', DAY, { settled: 40n, total: 40n }, ['fund']],
    ['accepted', 'borrower', d.drawBy - FUND_CUTOFF + 1, none, []],
    ['accepted', 'borrower', d.releaseBy + 1, locked, []],
    ['accepted', 'borrower', d.refundFrom + 1, locked, ['refund']],
    ['accepted', 'borrower', d.refundFrom + 1, none, []],
    ['accepted', 'lender', DAY, none, ['release']],
    ['accepted', 'lender', DAY, pending, ['release']],
    ['accepted', 'lender', DAY, locked, ['confirm', 'release']],
    ['accepted', 'lender', d.drawBy + 1, locked, ['release']],
    ['accepted', 'lender', d.refundFrom + 1, none, ['release']],

    ['confirmed', 'borrower', DAY, locked, ['draw']],
    ['confirmed', 'borrower', d.drawBy - SIGN_CUTOFF + 1, locked, []],
    ['confirmed', 'borrower', d.releaseBy + 1, locked, ['claimFault']],
    ['confirmed', 'lender', DAY, locked, []],
    ['confirmed', 'lender', d.drawBy + 1, locked, ['release']],
    ['confirmed', 'lender', d.releaseBy + 1, locked, []],

    ['drawn', 'borrower', 20 * DAY, locked, ['repay']],
    ['drawn', 'borrower', d.dueBy + 1, locked, []],
    ['drawn', 'borrower', d.refundFrom + 1, locked, ['refund']],
    ['drawn', 'lender', 20 * DAY, locked, []],
    ['drawn', 'lender', d.dueBy + 1, locked, ['claimDefault']],

    ['repaid', 'lender', 20 * DAY, locked, ['release']],
    ['repaid', 'lender', d.releaseBy + 1, locked, []],
    ['repaid', 'lender', d.seizeFrom + 1, locked, ['seize']],
    ['repaid', 'borrower', 20 * DAY, locked, []],
    ['repaid', 'borrower', d.releaseBy + 1, locked, ['claimFault']],

    ['released', 'borrower', 20 * DAY, locked, ['collect']],
    ['released', 'borrower', 20 * DAY, none, []],
    ['released', 'lender', 20 * DAY, locked, []],

    ['defaulted', 'lender', d.dueBy + 1, locked, []],
    ['defaulted', 'lender', d.seizeFrom + 1, locked, ['seize']],
    ['defaulted', 'lender', d.seizeFrom + 1, none, []],
    ['defaulted', 'borrower', d.seizeFrom + 1, locked, []],
    ['defaulted', 'borrower', d.refundFrom + 1, locked, ['refund']],

    ['faulted', 'borrower', d.seizeFrom, locked, []],
    ['faulted', 'borrower', d.refundFrom + 1, locked, ['refund']],
    ['faulted', 'borrower', d.refundFrom + 1, none, []],

    ['cancelled', 'lender', 0, none, []],
  ]

  it.each(table)('%s, seen by the %s at %i', (state, role, now, coins, expected) => {
    expect(actions(state, role, now, coins)).toEqual(expected)
  })

  it('lets a lender take the ZEC after a fault only if the borrower drew the money', () => {
    expect(actions('faulted', 'lender', d.seizeFrom + 1, locked, { a: SECRET })).toEqual(['seize'])
    expect(actions('faulted', 'lender', d.seizeFrom + 1, locked, { a: ZERO })).toEqual([])
  })

  it('gives strangers nothing to press and every state some words', () => {
    for (const state of LOAN_STATES.filter((s) => s !== 'none')) {
      for (const now of [DAY, 20 * DAY, 41 * DAY, 44 * DAY, 60 * DAY]) {
        for (const role of ['lender', 'borrower', 'visitor'] as const) {
          const step = nextStep(loan(state), role, now, locked)
          expect(step.title).not.toBe('')
          if (role === 'visitor') expect(step.actions).toEqual([])
          if (step.until !== undefined) expect(step.until).toBeGreaterThanOrEqual(now)
        }
      }
    }
  })

  it('marks a step urgent when missing it costs money', () => {
    expect(nextStep(loan('repaid'), 'lender', 20 * DAY, locked)).toMatchObject({ until: d.releaseBy, urgent: true })
    expect(nextStep(loan('released', { a: SECRET }), 'borrower', 20 * DAY, locked)).toMatchObject({ until: d.seizeFrom, urgent: true })
    expect(nextStep(loan('drawn'), 'borrower', 20 * DAY, locked)).toMatchObject({ until: d.dueBy, urgent: true })
    // Without a, the lender has no way to take the ZEC, so there is no rush.
    expect(nextStep(loan('released'), 'borrower', 20 * DAY, locked).urgent).toBe(false)
  })
})
