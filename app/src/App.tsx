import { useEffect, useState } from 'preact/hooks'
import { loanState, tokenAbi } from '../../sdk/src/desk.ts'
import { bnb, type Desk, type NumberedLoan, readDesk, type Wallet } from './bnb.ts'
import { config } from './config.ts'
import { warpDevnet } from './devnet.ts'
import { dollars, perZec, short, usd, when } from './format.ts'
import { type KeyRing, unlock } from './keys.ts'
import { LoanPage, roleIn } from './LoanPage.tsx'
import { OfferForm } from './OfferForm.tsx'
import { SessionContext, useSession } from './session.ts'
import { CLOSED, nextStep } from './steps.ts'
import { Ticket } from './Ticket.tsx'
import { Act, usePoll } from './ui.tsx'
import { demoWallets, discoverWallets, type WalletOption } from './wallets.ts'
import { readEscrow } from './zec.ts'

const REPOSITORY = 'https://github.com/SgtMetz/zecpledge'

export function App() {
  return config.desk ? <Page address={config.desk} /> : <Preview />
}

/** What a build without a deployed contract shows. */
function Preview() {
  return (
    <>
      <header>
        <Mark />
      </header>
      <main>
        <section>
          <h1>Borrow dollars on BNB Chain. Leave your ZEC on Zcash.</h1>
          <p class="lead">
            ZecPledge does not have a contract on a public test network yet. This is a whole loan on a private copy of both chains, with the
            waiting cut out.
          </p>
          <video controls preload="metadata" src="demo.mp4">
            <track kind="captions" src="demo.vtt" srclang="en" label="English" />
          </video>
          <p>
            <a href={REPOSITORY}>Read the code, or run it yourself</a>
          </p>
          <p class="fine">Setting up your own copy? Deploy the contracts, set VITE_DESK to the PledgeDesk address and build again.</p>
        </section>
      </main>
    </>
  )
}

const Mark = () => (
  <a class="mark" href="#/">
    <span>Zec</span>
    <span>Pledge</span>
  </a>
)

function Page({ address }: { address: `0x${string}` }) {
  const desk = usePoll(() => readDesk(address), config.pollMs, [address])
  const price = usePoll(readPrice, 120_000, [])
  const route = useRoute()
  const [wallet, setWallet] = useState<Wallet>()
  const [keys, setKeys] = useState<KeyRing>()

  const use = (next: Wallet | undefined) => {
    setWallet(next)
    setKeys(undefined)
  }
  return (
    <>
      <header>
        <Mark />
        <span class="network">{config.name}</span>
        <WalletMenu wallet={wallet} use={use} desk={desk.value} />
      </header>
      <main>
        {desk.error && <p class="cover bad">BNB Chain is not answering: {desk.error}</p>}
        {desk.value ? (
          <SessionContext.Provider
            value={{
              desk: desk.value,
              wallet,
              keys,
              price: price.value,
              refresh: desk.refresh,
              unlock: async () => {
                if (keys) return keys
                if (!wallet) throw new Error('Connect a wallet first')
                const ring = await unlock(wallet)
                setKeys(() => ring)
                return ring
              },
            }}
          >
            <Route path={route} />
            {config.devnet && <Clock />}
          </SessionContext.Provider>
        ) : (
          !desk.error && <p>Loading loans…</p>
        )}
      </main>
    </>
  )
}

function Route({ path }: { path: string }) {
  const { desk, wallet } = useSession()
  if (path === '/lend') return <OfferForm />
  const id = /^\/loan\/(\d+)$/.exec(path)?.[1]
  if (id) {
    const loan = desk.loans[Number(id) - 1]
    // A different viewer gets a fresh page, so nothing typed or sent by one account shows up for another.
    return loan ? <LoanPage key={`${id}:${wallet?.address}`} loan={loan} /> : <p>There is no loan number {id}.</p>
  }
  return <Home />
}

function Home() {
  const { desk, wallet, price } = useSession()
  const role = (loan: NumberedLoan) => roleIn(loan, wallet?.address)
  const mine = desk.loans.filter((l) => role(l) === 'lender' || (role(l) === 'borrower' && loanState(l) !== 'open')).reverse()
  const offers = desk.loans.filter((l) => loanState(l) === 'open' && role(l) !== 'lender').reverse()
  const withEscrow = mine.filter((l) => l.deadlines.drawBy > 0)
  const escrows = usePoll(
    async () => new Map(await Promise.all(withEscrow.map(async (l) => [l.id, await readEscrow(l)] as const))),
    config.pollMs,
    [withEscrow.map((l) => l.id).join()],
  )

  /** A loan is only over once its escrow is empty: the money may be settled while somebody still has ZEC to collect. */
  const over = (l: NumberedLoan) => CLOSED.has(loanState(l)) && (l.deadlines.drawBy === 0 || escrows.value?.get(l.id)?.total === 0n)
  const next = (l: NumberedLoan) => {
    const escrow = l.deadlines.drawBy === 0 ? { settled: 0n, total: 0n } : escrows.value?.get(l.id)
    return escrow ? nextStep(l, role(l), desk.now, escrow).title : 'Checking Zcash…'
  }
  const cover = (l: NumberedLoan) => `covered up to ${dollars(perZec(l.terms.principal + l.terms.bond, l.terms.collateral))} each`

  return (
    <>
      <section class="intro">
        <h1>Borrow dollars on BNB Chain. Leave your ZEC on Zcash.</h1>
        <p class="lead">
          Your ZEC waits in a Zcash address that only you or your lender can ever spend from, under rules fixed before you send it. No
          bridge, no wrapped ZEC, nobody in the middle.
        </p>
        <p class="actions intro-links">
          <a class="button" href="#/lend">
            Lend against ZEC
          </a>
          <a href="demo.mp4">Watch a whole loan</a>
        </p>
      </section>
      <List title="Your loans" loans={mine.filter((l) => !over(l))} note={next} />
      <section>
        <h2>Offers</h2>
        {price !== undefined && <p class="fine">ZEC is about {dollars(price)} right now.</p>}
        {offers.length === 0 && <p>No open offers right now.</p>}
        {offers.map((loan) => (
          <Ticket key={loan.id} loan={loan} note={cover(loan)} link />
        ))}
      </section>
      <List title="Finished" loans={mine.filter(over)} note={() => 'nothing in escrow'} />
    </>
  )
}

function List({ title, loans, note }: { title: string; loans: NumberedLoan[]; note: (loan: NumberedLoan) => string }) {
  if (loans.length === 0) return null
  return (
    <section>
      <h2>{title}</h2>
      {loans.map((loan) => (
        <Ticket key={loan.id} loan={loan} note={note(loan)} link />
      ))}
    </section>
  )
}

function WalletMenu({ wallet, use, desk }: { wallet: Wallet | undefined; use: (w: Wallet | undefined) => void; desk: Desk | undefined }) {
  const [options, setOptions] = useState<WalletOption[]>(config.devnet ? demoWallets : [])
  const [open, setOpen] = useState(false)
  useEffect(() => (config.devnet ? undefined : discoverWallets(setOptions)), [])
  const token = desk?.token
  const balance = usePoll(
    async () =>
      wallet && token ? bnb.readContract({ address: token, abi: tokenAbi, functionName: 'balanceOf', args: [wallet.address] }) : undefined,
    config.pollMs,
    [wallet, token],
  )

  if (wallet && !open) {
    return (
      <div class="wallet">
        {balance.value !== undefined && <span>{usd(balance.value)}</span>}
        {config.testMoney && token && balance.value !== undefined && balance.value < 10n ** 21n && (
          <Act
            quiet
            run={async () => {
              await wallet.call(token, tokenAbi, 'mint', [5000n * 10n ** 18n])
              await balance.refresh()
            }}
          >
            Get test dollars
          </Act>
        )}
        <button type="button" class="quiet" onClick={() => setOpen(true)}>
          {short(wallet.address)}
        </button>
      </div>
    )
  }
  return (
    <div class="wallet">
      {options.length === 0 && (
        <span class="fine">
          No wallet found. <a href="https://zknoir.com">Get Noir Wallet</a>
        </span>
      )}
      {options.map((option) => (
        <Act
          key={option.name}
          quiet
          run={async () => {
            use(await option.connect())
            setOpen(false)
          }}
        >
          {option.icon && <img src={option.icon} alt="" width="16" height="16" />} {option.name}
        </Act>
      ))}
      {wallet && (
        <button
          type="button"
          class="quiet"
          onClick={() => {
            use(undefined)
            setOpen(false)
          }}
        >
          Disconnect
        </button>
      )}
    </div>
  )
}

/** Both devnet chains share one clock. Moving it is how a 30-day loan fits into a minute. */
function Clock() {
  const { desk, refresh } = useSession()
  const jump = (seconds: number) => async () => {
    await warpDevnet(desk.now + seconds)
    await refresh()
  }
  return (
    <aside class="clock">
      <span>
        Devnet clock <strong>{when(desk.now)}</strong>
      </span>
      <Act quiet run={jump(3600)}>
        +1 hour
      </Act>
      <Act quiet run={jump(86400)}>
        +1 day
      </Act>
      <Act quiet run={jump(7 * 86400)}>
        +1 week
      </Act>
    </aside>
  )
}

function useRoute(): string {
  const read = () => location.hash.replace(/^#/, '') || '/'
  const [path, setPath] = useState(read)
  useEffect(() => {
    const update = () => {
      setPath(read())
      scrollTo(0, 0)
    }
    addEventListener('hashchange', update)
    return () => removeEventListener('hashchange', update)
  }, [])
  return path
}

async function readPrice(): Promise<number> {
  const response = await fetch('https://api.coinbase.com/v2/prices/ZEC-USD/spot')
  const price = Number((await response.json()).data.amount)
  if (!(price > 0)) throw new Error('No price')
  return price
}
