import { useState } from 'preact/hooks'
import { renderSVG } from 'uqr'
import { bytesToHex, hexToBytes, isAddressEqual, zeroAddress } from 'viem'
import { deskAbi, escrowAddress, loanState, toContractKey } from '../../sdk/src/desk.ts'
import type { LoanKeys } from '../../sdk/src/keys.ts'
import type { NumberedLoan } from './bnb.ts'
import { Cover } from './Cover.tsx'
import { config } from './config.ts'
import { payOnDevnet } from './devnet.ts'
import { short, span, usd, when, zec } from './format.ts'
import { useSession } from './session.ts'
import { type Action, CLOSED, nextStep, type Role, type Step } from './steps.ts'
import { Ticket } from './Ticket.tsx'
import { Act, Copy, usePoll } from './ui.tsx'
import {
  demoAddress,
  type EscrowView,
  noirAddress,
  noirInstalled,
  ownsKeys,
  payWithNoir,
  readEscrow,
  sentTx,
  shieldWithNoir,
  takeCollateral,
} from './zec.ts'

export function roleIn(loan: NumberedLoan, address: `0x${string}` | undefined): Role {
  if (!address) return 'visitor'
  if (isAddressEqual(loan.lender, address)) return 'lender'
  if (loan.borrower === zeroAddress || isAddressEqual(loan.borrower, address)) return 'borrower'
  return 'visitor'
}

const EMPTY: EscrowView = { utxos: [], total: 0n, settled: 0n, confirmations: 0 }

export function LoanPage({ loan }: { loan: NumberedLoan }) {
  const { desk, wallet, price } = useSession()
  const state = loanState(loan)
  const hasEscrow = loan.deadlines.drawBy > 0
  const escrow = usePoll(() => (hasEscrow ? readEscrow(loan) : Promise.resolve(EMPTY)), config.pollMs, [loan.id, hasEscrow])
  const role = roleIn(loan, wallet?.address)
  const step = escrow.value && nextStep(loan, role, desk.now, escrow.value)

  return (
    <section>
      <a class="back" href="#/">
        ← All loans
      </a>
      <Ticket loan={loan} note={hasEscrow && escrow.value ? held(escrow.value) : undefined} />
      {state === 'open' && role !== 'lender' && <Cover terms={loan.terms} price={price} />}
      {step ? (
        <Next loan={loan} role={role} step={step} escrow={escrow.value!} />
      ) : (
        <p class="next">{escrow.error ? `Zcash is not answering: ${escrow.error}` : 'Checking Zcash…'}</p>
      )}
      <Dates loan={loan} />
      <Facts loan={loan} role={role} emptied={escrow.value?.total === 0n && CLOSED.has(state)} />
    </section>
  )
}

function held(escrow: EscrowView): string {
  if (escrow.total === 0n) return 'nothing in escrow'
  const waiting = escrow.confirmations < config.confirmations
  return `${zec(escrow.total)} in escrow${waiting ? `, ${escrow.confirmations} of ${config.confirmations} blocks` : ''}`
}

function Next({ loan, role, step, escrow }: { loan: NumberedLoan; role: Role; step: Step; escrow: EscrowView }) {
  const { desk } = useSession()
  return (
    <div class={`next ${step.urgent ? 'urgent' : ''}`}>
      <h2>{step.title}</h2>
      {step.body && <p>{step.body}</p>}
      {step.until !== undefined && (
        <p class="until">
          Until {when(step.until)} <span class="fine">({span(step.until - desk.now)} left)</span>
        </p>
      )}
      {step.actions.length > 0 && (
        <div class="actions">
          {step.actions.map((action, i) => (
            <Do key={action} action={action} loan={loan} role={role} escrow={escrow} quiet={i > 0} />
          ))}
        </div>
      )}
    </div>
  )
}

function Do({ action, loan, role, escrow, quiet }: { action: Action; loan: NumberedLoan; role: Role; escrow: EscrowView; quiet: boolean }) {
  const { desk, wallet, unlock, refresh } = useSession()
  if (!wallet) return null
  const { principal, interest, bond } = loan.terms

  /** This loan's keys, checked against the ones it was made with. */
  const loanKeys = async () => {
    const side = role === 'lender' ? 'lender' : 'borrower'
    const keys = (await unlock())(side, side === 'lender' ? loan.lenderKeyNonce : loan.id)
    if (!ownsKeys(loan, side, keys)) throw new Error('This wallet’s signature does not recreate the keys this loan was made with.')
    return keys
  }
  const call = async (name: string, ...args: unknown[]) => {
    await wallet.call(config.desk!, deskAbi, name, [loan.id, ...args])
    await refresh()
  }
  const button = (label: string, run: () => Promise<unknown>, busy?: string) => (
    <Act run={run} quiet={quiet} {...(busy ? { busy } : {})}>
      {label}
    </Act>
  )

  switch (action) {
    case 'cancel':
      return button('Withdraw offer', () => call('cancel'))
    case 'accept':
      return button('Accept this loan', async () => {
        const keys = (await unlock())('borrower', loan.id)
        await call('accept', bytesToHex(keys.secretHash), toContractKey(keys.publicKey))
      })
    case 'fund':
      return <Fund loan={loan} missing={loan.terms.collateral - escrow.total} check={loanKeys} />
    case 'confirm':
      return button('Confirm the ZEC', () => {
        const payment = escrow.utxos.reduce((best, u) => (u.value > best.value ? u : best))
        return call('confirm', `0x${payment.txid}`)
      })
    case 'draw':
      return button(`Draw ${usd(principal)}`, async () => call('draw', bytesToHex((await loanKeys()).secret)))
    case 'repay':
      return button(`Repay ${usd(principal + interest)}`, async () => {
        await wallet.allow(desk.token, principal + interest)
        await call('repay')
      })
    case 'release': {
      const label =
        loanState(loan) === 'repaid' ? `Collect ${usd(principal + interest + bond)}` : `Back out and take ${usd(principal + bond)}`
      return button(label, async () => call('release', bytesToHex((await loanKeys()).secret)))
    }
    case 'claimDefault':
      return button(`Take back your ${usd(bond)} bond`, () => call('claimDefault'))
    case 'claimFault': {
      const repaid = loanState(loan) === 'repaid' ? interest : 0n
      return button(`Claim ${usd(principal + repaid + bond)}`, () => call('claimFault'))
    }
    case 'collect':
    case 'refund':
    case 'seize':
      return <Take action={action} loan={loan} keys={loanKeys} />
  }
}

/** Shows where to send the ZEC, but only to somebody who can prove they could get it back. */
function Fund({ loan, missing, check }: { loan: NumberedLoan; missing: bigint; check: () => Promise<unknown> }) {
  const { keys } = useSession()
  const [ready, setReady] = useState(false)
  const [sent, setSent] = useState(() => sentTx.get('paid', loan))
  const pay = async (send: () => Promise<string>) => {
    const txid = await send()
    sentTx.set('paid', loan, txid)
    setSent(txid)
  }
  const address = escrowAddress(loan, config.zcashNetwork)

  // With part of the collateral already there, the earlier payment has arrived and another one is due.
  if (sent && missing === loan.terms.collateral) {
    return (
      <div>
        <p>
          You sent it in <Tx id={sent} />. It shows up here with the next Zcash block. Do not send it again.
        </p>
        <Act quiet run={async () => setSent(undefined)}>
          It never arrived
        </Act>
      </div>
    )
  }
  if (!ready || !keys) {
    return (
      <Act
        run={async () => {
          await check()
          setReady(true)
        }}
      >
        Show the escrow address
      </Act>
    )
  }
  const amount = zec(missing)
  return (
    <div class="fund">
      <img class="qr" alt="Payment code for Zcash wallets" src={qr(`zcash:${address}?amount=${amount.replace(' ZEC', '')}`)} />
      <div>
        <p>
          Send exactly <strong>{amount}</strong> to
        </p>
        <p class="address">{address}</p>
        <div class="actions">
          {config.devnet && <Act run={() => pay(() => payOnDevnet(address, missing))}>Send {amount} from the devnet miner</Act>}
          {noirInstalled() && (
            <Act run={() => pay(() => payWithNoir(address, missing))} busy="Approve it in Noir Wallet…">
              Send with Noir Wallet
            </Act>
          )}
          <Copy text={address} label="Copy address" />
        </div>
        <p class="fine">
          {noirInstalled()
            ? 'Noir Wallet pays from your shielded balance, so nobody can see where the ZEC came from.'
            : 'Pay from a shielded balance and nobody can see where the ZEC came from. Any Zcash wallet works.'}
        </p>
      </div>
    </div>
  )
}

const qr = (text: string) => `data:image/svg+xml,${encodeURIComponent(renderSVG(text, { border: 1 }))}`

function Take({ action, loan, keys }: { action: 'collect' | 'refund' | 'seize'; loan: NumberedLoan; keys: () => Promise<LoanKeys> }) {
  const [to, setTo] = useState('')
  const [sent, setSent] = useState<string>()
  if (sent) {
    return (
      <div>
        <p>
          On its way in <Tx id={sent} />.
        </p>
        {noirInstalled() && !config.devnet && (
          <Act run={shieldWithNoir} quiet busy="Approve it in Noir Wallet…">
            Shield it in Noir Wallet once it arrives
          </Act>
        )}
      </div>
    )
  }
  return (
    <div class="take">
      <label>
        <span>Send it to</span>
        <span class="input">
          <input
            value={to}
            placeholder={config.zcashNetwork === 'main' ? 't1…' : 'tm…'}
            spellcheck={false}
            onInput={(e) => setTo(e.currentTarget.value)}
          />
        </span>
        <span class="fine">A transparent Zcash address. Shield the ZEC from your wallet afterwards.</span>
      </label>
      <div class="actions">
        <Act
          disabled={!to.trim()}
          run={async () => {
            const k = await keys()
            const path =
              action === 'collect'
                ? ({ kind: 'returned', b: hexToBytes(loan.b) } as const)
                : action === 'seize'
                  ? ({ kind: 'defaulted', a: hexToBytes(loan.a) } as const)
                  : ({ kind: 'undrawn' } as const)
            setSent((await takeCollateral(loan, k, path, to)).txid)
          }}
        >
          Take the ZEC
        </Act>
        {noirInstalled() && (
          <Act quiet run={async () => setTo(await noirAddress())}>
            Use my Noir Wallet address
          </Act>
        )}
        {config.devnet && (
          <Act quiet run={async () => setTo(demoAddress(await keys()))}>
            Use a demo address
          </Act>
        )}
      </div>
    </div>
  )
}

function Tx({ id }: { id: string }) {
  const url = config.zcashTxUrl?.(id)
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {short(id)}
    </a>
  ) : (
    <code title={id}>{short(id)}</code>
  )
}

function Dates({ loan }: { loan: NumberedLoan }) {
  const { desk } = useSession()
  const { drawBy, dueBy, releaseBy, seizeFrom, refundFrom } = loan.deadlines
  if (!drawBy) {
    return (
      <p class="fine">
        After you accept: {span(loan.terms.setupTime)} to lock the ZEC and draw, then {span(loan.terms.term)} to repay. The lender then has{' '}
        {span(desk.windows.release)} to hand back the ZEC.
      </p>
    )
  }
  const rows: [number, string, string][] = [
    [drawBy, 'Last chance to draw', 'BNB Chain'],
    [dueBy, 'Repayment due', 'BNB Chain'],
    [releaseBy, 'Last chance for the lender to collect', 'BNB Chain'],
    [seizeFrom, 'After a default, the lender can take the ZEC', 'Zcash'],
    [refundFrom, 'Whatever happened, the borrower can take the ZEC', 'Zcash'],
  ]
  return (
    <ol class="dates">
      {rows.map(([time, label, chain]) => (
        <li key={label} class={time < desk.now ? 'past' : ''}>
          <time>{when(time)}</time>
          <span>{label}</span>
          <span class="fine">{chain}</span>
        </li>
      ))}
    </ol>
  )
}

function Facts({ loan, role, emptied }: { loan: NumberedLoan; role: Role; emptied: boolean }) {
  const taken = emptied ? sentTx.get('taken', loan) : undefined
  const you = (who: Role) => (role === who && loan.borrower !== zeroAddress ? ' (you)' : '')
  return (
    <dl class="facts">
      <dt>Lender</dt>
      <dd>
        {short(loan.lender)}
        {role === 'lender' ? ' (you)' : ''}
      </dd>
      <dt>Borrower</dt>
      <dd>{loan.borrower === zeroAddress ? 'anyone' : short(loan.borrower) + you('borrower')}</dd>
      <dt>Lender’s bond</dt>
      <dd>{usd(loan.terms.bond)}</dd>
      {loan.deadlines.drawBy > 0 && (
        <>
          <dt>Zcash escrow</dt>
          <dd class="address">{escrowAddress(loan, config.zcashNetwork)}</dd>
        </>
      )}
      {!/^0x0*$/.test(loan.fundingTxid) && (
        <>
          <dt>Locked in</dt>
          <dd>
            <Tx id={loan.fundingTxid.slice(2)} />
          </dd>
        </>
      )}
      {taken && (
        <>
          <dt>Taken out in</dt>
          <dd>
            <Tx id={taken} />
          </dd>
        </>
      )}
    </dl>
  )
}
