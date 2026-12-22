import { useState } from 'preact/hooks'
import { type Address, bytesToHex, isAddress, zeroAddress } from 'viem'
import { deskAbi, toContractKey } from '../../sdk/src/desk.ts'
import { Cover } from './Cover.tsx'
import { config } from './config.ts'
import { dollars, parseAmount, perZec, span, USD_DECIMALS, usd, ZEC_DECIMALS } from './format.ts'
import { freshNonce } from './keys.ts'
import { useSession } from './session.ts'
import { Act } from './ui.tsx'

const HOUR = 3600
const DAY = 24 * HOUR

const START = { principal: '400', interest: '8', bond: '600', collateral: '1', days: '30', hours: '24', borrower: '' }

export function OfferForm() {
  const { desk, wallet, price, unlock, refresh } = useSession()
  const [form, setForm] = useState(START)
  const field = (name: keyof typeof START, label: string, unit: string, hint?: string) => (
    <label>
      <span>{label}</span>
      <span class="input">
        <input
          value={form[name]}
          inputMode={name === 'borrower' ? 'text' : 'decimal'}
          onInput={(e) => setForm({ ...form, [name]: e.currentTarget.value })}
        />
        {unit && <span class="unit">{unit}</span>}
      </span>
      {hint && <span class="fine">{hint}</span>}
    </label>
  )

  const principal = parseAmount(form.principal, USD_DECIMALS)
  const interest = parseAmount(form.interest, USD_DECIMALS)
  const bond = parseAmount(form.bond, USD_DECIMALS)
  const collateral = parseAmount(form.collateral, ZEC_DECIMALS)
  const days = Number(form.days)
  const hours = Number(form.hours)
  const borrower = form.borrower.trim()
  const problem = !principal
    ? 'Enter how much you lend.'
    : interest === undefined
      ? 'Enter the interest, or 0.'
      : bond === undefined
        ? 'Enter your bond, or 0.'
        : !collateral
          ? 'Enter how much ZEC you want locked.'
          : !(Number.isInteger(days) && days >= 1 && days <= 365)
            ? 'The loan can run from 1 to 365 days.'
            : !(Number.isInteger(hours) && hours >= 4 && hours <= 168)
              ? 'Allow between 4 and 168 hours to get started.'
              : borrower && !isAddress(borrower)
                ? 'The borrower’s address is not valid.'
                : undefined

  const submit = async () => {
    if (!wallet || problem) return
    const nonce = freshNonce()
    const keys = (await unlock())('lender', nonce)
    const terms = {
      principal: principal!,
      interest: interest!,
      bond: bond!,
      collateral: collateral!,
      setupTime: hours * HOUR,
      term: days * DAY,
    }
    await wallet.allow(desk.token, terms.principal + terms.bond)
    await wallet.call(config.desk!, deskAbi, 'offer', [
      terms,
      bytesToHex(keys.secretHash),
      toContractKey(keys.publicKey),
      nonce,
      (borrower || zeroAddress) as Address,
    ])
    await refresh()
    location.hash = '#/'
  }

  return (
    <section>
      <h1>Lend against ZEC</h1>
      <p class="lead">You deposit the loan and a bond. If the borrower repays, you earn the interest. If they don’t, you get their ZEC.</p>
      <form class="offer" onSubmit={(e) => e.preventDefault()}>
        {field('principal', 'You lend', 'USD')}
        {field('interest', 'Interest for the whole term', 'USD')}
        {field('collateral', 'ZEC to lock', 'ZEC')}
        {field('bond', 'Your bond', 'USD', 'Returned to you when you release the ZEC or the borrower defaults.')}
        {field('days', 'Loan runs for', 'days')}
        {field('hours', 'Time to lock ZEC and draw', 'hours')}
        {field('borrower', 'Only this borrower (optional)', '', 'A BNB Chain address. Leave empty to lend to anyone.')}
      </form>
      {problem ? (
        <p class="cover bad">{problem}</p>
      ) : (
        <>
          <Cover terms={{ principal: principal!, bond: bond!, collateral: collateral! }} price={price} lender />
          <p class="cover">
            <strong>You are protected while ZEC stays above {dollars(perZec(principal!, collateral!))}.</strong> Below that, a borrower may
            keep the dollars and leave you the ZEC.
          </p>
          <p class="cover">
            <strong>You have to come back.</strong> Once you confirm a borrower’s ZEC, collect within {span(desk.windows.release)} of the
            due date, even if they never drew the dollars. Miss that and your whole deposit goes to them.
          </p>
        </>
      )}
      {wallet ? (
        <Act run={submit} disabled={problem !== undefined}>
          {problem ? 'Offer the loan' : `Deposit ${usd(principal! + bond!)} and offer the loan`}
        </Act>
      ) : (
        <p>Connect a wallet to make an offer.</p>
      )}
    </section>
  )
}
