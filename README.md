# ZecPledge

Borrow dollars on BNB Chain against ZEC that never leaves Zcash.

A ZEC holder who wants dollars on BNB Chain today has to sell, or hand their ZEC to a bridge, a custodian or a group of
signers and borrow against the copy. ZecPledge is a fixed-term loan of BSC-USD against **native ZEC**. The collateral
waits in a Zcash address that only the borrower or the lender can ever spend from, under conditions fixed before the
borrower sends it. There is no wrapped ZEC, bridge, oracle, attestor, admin key or upgrade path.

> Unaudited hackathon software. Use it on test networks only.

**What has been tested.** Every way a loan can end has been run against a real `anvil` and a real `zebrad` 8.0.1 in the test
suite, and a full repaid `0.01 tZEC` loan (**Loan #1**) has completed across **public BSC testnet** and **public Zcash
testnet** (transactions below). **What has not.** Paying the escrow with the Noir Wallet browser extension is written against
`@noir-wallet/sdk` 2.2.0 but has not been tried with the extension itself (including whether it can pay a `t2…` P2SH address);
Loan #1 locked its `0.01 tZEC` from a transparent Zcash testnet (`tm…`) wallet using the ZecPledge SDK, and the contracts have
not been audited.

## Live on public testnets

- **Web app:** <https://sgtmetz.github.io/zecpledge/>
- **PledgeDesk (BSC testnet, chain 97):** [`0x43cC3ad85176B7f62f02c00e12B2e30cDD87c3e3`](https://testnet.bscscan.com/address/0x43cC3ad85176B7f62f02c00e12B2e30cDD87c3e3)
- **TestUSD (BSC testnet):** [`0xbB31fE1654b60d2aE978Ae9e8Af780cd8CA67CCb`](https://testnet.bscscan.com/address/0xbB31fE1654b60d2aE978Ae9e8Af780cd8CA67CCb)

### Public testnet loan #1 (`0.01 tZEC` collateral, `4 tUSD` principal, `0.2 tUSD` interest, `6 tUSD` bond)

Escrow address on Zcash testnet: `t2GVFz8a7BfQip2D5W6Lt4R7YAff3MCisUR` (on-chain `hash160`: `0x6d054e57a74160444de2482e6b7b60a66cebf112`).

| Step                                                                          | Chain         | Transaction                                                                                                                |
| ----------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Offer (deposit `4` principal + `6` bond, publish `H(b)`)                      | BSC testnet   | [`0xe4c2a15c…521a7804`](https://testnet.bscscan.com/tx/0xe4c2a15cdc052aab01914bb453c8e419e6c297459e8452b35c54b29d521a7804) |
| Accept (publish `H(a)`, fix deadlines and `t2…` escrow)                       | BSC testnet   | [`0x961d9a05…b4fd28ba`](https://testnet.bscscan.com/tx/0x961d9a05fe41ab247eb10b7af538b263294a4940ec95d72ac1930d78b4fd28ba) |
| Lock `0.01 tZEC` into `t2…` P2SH escrow (block `4774699`, transparent wallet) | Zcash testnet | [`b0f031e4…0efa50b8`](https://testnet.cipherscan.app/tx/b0f031e4b6b286d2e7652e6d51234bee5b227a325b60ffac83455e460efa50b8)  |
| Confirm ZEC after 3 Zcash confirmations                                       | BSC testnet   | [`0x32125442…edb22da0`](https://testnet.bscscan.com/tx/0x32125442f0c2eb67c4ab78c303719fedbd7c6e1034f41821e39f0e31edb22da0) |
| Draw `4 tUSD` principal (reveals `a`)                                         | BSC testnet   | [`0xdc6f09ca…06a5688a`](https://testnet.bscscan.com/tx/0xdc6f09cadd46ddce419b5a536f12806fa68bde64e35783a8c9df35db06a5688a) |
| Repay `4.2 tUSD` (principal + interest)                                       | BSC testnet   | [`0x000390c1…f62d66b0`](https://testnet.bscscan.com/tx/0x000390c140c8fea3b3aec63a49fa269e3030b56f6f387c96e728c2c3f62d66b0) |
| Release `10.2 tUSD` to lender (reveals `b`)                                   | BSC testnet   | [`0x460e3ec3…8920f061`](https://testnet.bscscan.com/tx/0x460e3ec320b6ac03f10f6266cff752b1778538dcd8ec0c2e95d936f8b920f061) |
| Collect `0.00985 tZEC` from `t2…` escrow with on-chain `b` (block `4774704`)  | Zcash testnet | [`b0b486f3…ea9b69cb`](https://testnet.cipherscan.app/tx/b0b486f3ccaa129e49b17cc43134e5e717230b71528a62b87dd47141ea9b69cb)  |

![A loan page: 400 dollars on BNB Chain, 1 ZEC on Zcash, and the escrow address to lock it in](docs/loan.jpg)

[Watch a whole loan in 84 seconds](https://sgtmetz.github.io/zecpledge/demo.mp4), filmed on the local devnet with the waiting cut out. The voice is synthetic.

## How it works

Two secrets tie the chains together. The borrower holds `a`, the lender holds `b`, and only their hashes are public.

- To take the dollars, the borrower has to reveal `a`. That gives the lender what they need to seize the ZEC if the loan
  is not repaid.
- To take any money back, the lender has to reveal `b`. That gives the borrower what they need to collect the ZEC.

```mermaid
sequenceDiagram
    participant L as Lender
    participant D as PledgeDesk (BNB Chain)
    participant B as Borrower
    participant E as Escrow address (Zcash)
    L->>D: offer: deposit loan + bond, publish hash(b)
    B->>D: accept: publish hash(a), fix all deadlines
    B->>E: send ZEC, from a shielded balance
    L->>D: confirm: the ZEC has arrived
    B->>D: draw: reveal a, receive the dollars
    alt repaid
        B->>D: repay loan + interest
        L->>D: release: reveal b, receive repayment + bond
        B->>E: collect the ZEC with b
    else not repaid
        L->>D: claimDefault: take the bond back
        L->>E: after the time lock, seize the ZEC with a
    end
```

The Zcash side is an ordinary P2SH output with three ways to spend it:

| Who      | Needs        | When               | Used for                                    |
| -------- | ------------ | ------------------ | ------------------------------------------- |
| Borrower | `b`          | any time           | Loan repaid, or the lender backed out       |
| Lender   | `a`          | after `seizeFrom`  | Borrower drew the dollars and did not repay |
| Borrower | nothing else | after `refundFrom` | Safety net if everybody disappears          |

What happens when somebody misbehaves:

| Situation                                          | Outcome                                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Borrower never sends the ZEC, or never draws       | Lender reveals `b` and takes the deposit back. Any ZEC is freed by the same step.      |
| Borrower does not repay                            | Borrower keeps the dollars, lender gets the bond and all of the ZEC.                   |
| Lender backs out after the ZEC is locked           | They must reveal `b` to get their money, so the borrower collects the ZEC at once.     |
| Lender ignores a repayment, hoping to keep the ZEC | Borrower gets the repayment back and the bond on top.                                  |
| Lender confirms the ZEC and disappears             | Borrower gets all the money held on BNB Chain, and the ZEC once `refundFrom` passes.   |
| Lender disappears without confirming               | Borrower gets the ZEC back once `refundFrom` passes. The deposit waits for the lender. |

`PledgeDesk` derives the Zcash address itself, byte for byte the same as the SDK, so both sides can check where the ZEC
goes without trusting this website.

## Try it on your machine

Both chains run locally: a real BNB Chain development node (`anvil`) and a real Zcash node (`zebrad` on a private
network, with the same NU8 upgrade as today's testnet). You need:

- Node.js 22.18 or newer
- [Foundry](https://getfoundry.sh) (`forge` and `anvil`)
- [zebrad 8](https://github.com/ZcashFoundation/zebra/releases). The releases are Linux binaries. On Windows, unpack one inside
  WSL and set `ZEBRAD=wsl:/home/you/zebrad`.

```sh
npm ci
npm run devnet      # then open http://localhost:5173
```

The page has a demo lender, a demo borrower and a button that sends test ZEC, so no wallet is needed. The clock at the
bottom moves both chains at once. A whole 30-day loan takes about two minutes:

1. **Demo lender**: Get test dollars, Lend against ZEC, offer the loan.
2. **Demo borrower**: open the offer, accept it, show the escrow address, send 1 ZEC from the devnet miner.
3. **Demo lender**: open the loan and confirm the ZEC.
4. **Demo borrower**: draw the dollars. Press _Get test dollars_ for the interest, then repay.
5. **Demo lender**: collect. **Demo borrower**: take the ZEC back.

To see a default instead, skip the repayment and move the clock past the due date.

## Tests

```sh
npm run test:contracts   # contract unit tests and invariants
npm test                 # SDK and web app logic
npm run e2e              # whole loans across anvil and zebrad, nothing mocked
npm run lint && npm run typecheck && npm run build
```

- Zcash signature hashing is checked against the [official ZIP 244 test vectors](https://github.com/zcash/zcash-test-vectors).
- The end-to-end tests run six complete loans, each on its own pair of nodes: repaid, defaulted, never drawn, lender backs
  out, lender vanishes after the repayment, lender never answers. They also check that `zebrad` refuses the spends that must not work, and for the right reason: early,
  wrong secret, wrong key, and a seizure with a forged lock time.
- The invariant tests check that the desk always holds exactly what its loans are owed, that a lender is never paid out of an
  accepted loan without revealing `b` or a real default, and that a borrower is never paid before the lender confirms the ZEC.

## Deploy to BSC testnet

```sh
cast wallet import zecpledge --interactive     # use a throwaway testnet key, funded from the BNB Chain faucet
forge script contracts/script/Deploy.s.sol --root contracts --rpc-url https://bsc-testnet-rpc.publicnode.com \
  --account zecpledge --broadcast
```

Copy the `desk` address it prints into `.env` as `VITE_DESK=0x…`, then:

```sh
npm run check:testnet    # read-only check of both public endpoints and the desk
npm run build            # static site in dist/, for any web host
```

The site talks to BSC testnet and to a public Zcash testnet server directly from the browser, and asks Coinbase for the price of
ZEC. It has no backend.

To run a loan there, use [Noir Wallet](https://zknoir.com) in Testnet Mode, or any browser wallet for BNB Chain together with
any Zcash testnet wallet that can pay a `t2…` address.

## Build on it

The SDK has no dependency on the web app.

```ts
import { deriveLoanKeys, escrowAddress, LightwalletdClient, spendEscrow, loanEscrow } from './sdk/src/index.ts'

// Keys come from one wallet signature, so there is nothing to back up.
const keys = deriveLoanKeys(signature, 'borrower', loanId)

// Everything about the escrow is rebuilt from the loan's record on BNB Chain.
const loan = await bnb.readContract({ address: desk, abi: deskAbi, functionName: 'getLoan', args: [loanId] })
const address = escrowAddress(loan, 'test')

// Collect the ZEC once the lender has revealed b.
const zcash = new LightwalletdClient('https://testnet.lwd.zfnd.org')
const { branchId } = await zcash.info()
const tx = spendEscrow({
  escrow: loanEscrow(loan),
  path: { kind: 'returned', b: hexToBytes(loan.b) },
  privateKey: keys.privateKey,
  utxos: await zcash.utxos(address),
  to: 'tm…',
  network: 'test',
  branchId,
})
await zcash.broadcast(tx.hex)
```

The app integrates Noir Wallet via EIP-6963 (to sign on BNB Chain) and [`@noir-wallet/sdk`](https://www.npmjs.com/package/@noir-wallet/sdk)
(to pay the escrow from a shielded balance) in [app/src/zec.ts](app/src/zec.ts). As noted above, the Noir Wallet browser extension
itself has not been live-tested with this app yet; any EVM wallet + Zcash testnet wallet capable of paying a `t2…` address works.

| Path                            | What it is                                                          |
| ------------------------------- | ------------------------------------------------------------------- |
| `contracts/src/PledgeDesk.sol`  | The loans                                                           |
| `contracts/src/ZcashScript.sol` | Builds the Zcash redeem script on chain                             |
| `sdk/src`                       | Script, transaction signing, keys, Zcash clients, contract bindings |
| `app`                           | The web app                                                         |
| `devnet`                        | Starts both nodes, for the tests and for `npm run devnet`           |
| `e2e`                           | Loans across both chains                                            |

## What to know before relying on it

**Privacy.** The escrow address, the amount and the loan terms are public, and so is the link between them. What stays private
is where the ZEC came from, if it is paid from a shielded balance, and everything else the borrower holds. The ZEC comes back
to a transparent address and should be shielded again from the wallet.

**The bond has to match the price of ZEC.** A lender who keeps the collateral gives up the loan and the bond. If the ZEC is
worth more than both together, keeping it pays. The web app shows the price up to which a borrower is covered and warns when
an offer falls short, but the contract cannot know the price. In practice a lender ties up about as much as the ZEC is worth.

**Lenders have to show up.** Once a lender has confirmed the ZEC, they must collect before `releaseBy`, even if the borrower
never drew the dollars. Otherwise the borrower is paid everything that was deposited.

**Borrowers have to show up too.** After the lender has collected a repayment, the ZEC has to be taken out before `seizeFrom`.
After that, the lender could take it as well. A lender who collects at the last minute leaves the borrower one day for this.

**Defaults are not proportional.** A borrower who misses the due date loses all of the ZEC, whatever it is worth.

**The web app believes its servers.** It reads both chains from one public server each, so a dishonest server could show ZEC
that is not there. A lender with real money at stake should point `VITE_BNB_URL` and `VITE_ZCASH_URL` at nodes they run.

**Timing.** Zcash compares time locks with the median time of recent blocks, which runs a few minutes behind. `PledgeDesk`
leaves a full day between the last moment the lender can collect and the first moment they can seize.

**Wallet signatures.** Escrow keys come from a signature. Anyone who obtains it controls that wallet's escrows, and a wallet
that signs differently each time cannot be used. The app checks for the second case before any money moves.

## License

MIT. The ZIP 244 vectors in `sdk/test/vectors` come from
[zcash/zcash-test-vectors](https://github.com/zcash/zcash-test-vectors), MIT or Apache 2.0.
