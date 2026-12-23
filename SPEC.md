# ZecPledge spec

Target: BNB Privacy Hackathon, track "Shielded Labs × NoirWallet: Bringing ZEC to BNB Chain" ($10,000 pool).
Deadline: 2027-01-15 23:59 UTC.

## Problem

A ZEC holder who wants dollars on BNB Chain has to sell, or hand ZEC to a bridge, custodian or signer quorum and
borrow against the wrapped version. Both options give up either the position or control of the coins.

ZecPledge is a fixed-term loan of BSC-USD against **native ZEC that stays on Zcash**. The collateral sits in a
Zcash P2SH output that only the borrower or the lender can spend, under conditions fixed when the loan is accepted.
There is no wrapped ZEC, bridge, oracle, liquidation bot, attestor or admin key.

## Protocol

Two secrets. The borrower holds `a` and the lender holds `b`. Only their SHA-256 hashes are public at the start.

Zcash redeem script:

    IF    SIZE 32 EQUALVERIFY SHA256 <H(b)> EQUALVERIFY <borrower>                 # returned
    ELSE IF  <seizeFrom> CLTV DROP SIZE 32 EQUALVERIFY SHA256 <H(a)> EQUALVERIFY <lender>   # defaulted
         ELSE <refundFrom> CLTV DROP <borrower>                                    # never drawn
         ENDIF
    ENDIF CHECKSIG

BNB Chain contract (`PledgeDesk`), one token, no owner:

| Call           | Who      | From state                     | When        | Effect                                                       |
| -------------- | -------- | ------------------------------ | ----------- | ------------------------------------------------------------ |
| `offer`        | lender   | –                              | –           | Escrows principal + bond, publishes `H(b)`                   |
| `cancel`       | lender   | Open                           | –           | Returns principal + bond                                     |
| `accept`       | borrower | Open                           | –           | Publishes `H(a)`, fixes every deadline and the Zcash address |
| `confirm`      | lender   | Accepted                       | ≤ drawBy    | Lender has seen the ZEC                                      |
| `draw(a)`      | borrower | Confirmed                      | ≤ drawBy    | Pays principal, reveals `a`                                  |
| `repay`        | borrower | Drawn                          | ≤ dueBy     | Escrows principal + interest                                 |
| `release(b)`   | lender   | Accepted                       | any time    | Pays the lender, reveals `b`                                 |
| `release(b)`   | lender   | Confirmed after drawBy; Repaid | ≤ releaseBy | Pays the lender, reveals `b`                                 |
| `claimDefault` | lender   | Drawn                          | > dueBy     | Returns the bond; ZEC is seizable with `a`                   |
| `claimFault`   | borrower | Confirmed, Repaid              | > releaseBy | Pays the borrower everything held                            |

`drawBy < dueBy < releaseBy < seizeFrom < refundFrom`. The gap between `releaseBy` and `seizeFrom` is the safety margin for
clock differences between chains and for the borrower to get a transaction mined.

**Core invariant:** the lender cannot withdraw from an accepted loan without revealing `b`, unless the borrower drew the
principal and missed `dueBy`.

## Acceptance checklist

Track requirements (from the HackQuest page):

- [x] At least one verifiable end-to-end flow with a meaningful connection to BNB Chain
- [x] Native ZEC (live on Zcash testnet + BSC testnet; NoirWallet integration written against `@noir-wallet/sdk` 2.2.0, not yet tried with the browser extension itself — track explicitly welcomes compatible alternatives)
- [x] Accessible demo or reproducible run instructions (<https://sgtmetz.github.io/zecpledge/> and `npm run devnet`)
- [x] GitHub repository with setup and integration instructions (<https://github.com/SgtMetz/zecpledge>)
- [x] Verifiable evidence of the ZEC flow (real nodes in `e2e` + completed public testnet Loan #1 on BSC testnet `0x43cC3ad85176B7f62f02c00e12B2e30cDD87c3e3` and Zcash testnet)
- [x] Short explanation of the problem, use case and value to BNB Chain

Event requirements: code repository, app website, X post, video pitch.

Mine:

- [x] Zcash signature hashing matches the official ZIP-244 vectors
- [x] All three spend paths accepted by a real `zebrad`; early, wrong-key and wrong-secret spends rejected by it
- [x] The contract and the SDK derive the same Zcash address
- [x] Repay, default, never-drawn and lender-vanishes flows run across both chains
- [x] Web app completes a loan against both nodes
- [x] No mocked chain anywhere in the end-to-end tests

## Files

- `contracts/src/PledgeDesk.sol`, `ZcashScript.sol`, `TestUSD.sol` (testnet token)
- `sdk/src/`: script, transaction, address, key derivation, Zcash clients, desk ABI
- `devnet/`: starts `anvil` + `zebrad` regtest with one clock; also the local demo
- `e2e/`: loans across both nodes
- `app/`: web app

## Edge cases and failure modes

- Late `draw` leaks `a` without paying out: `b` is still needed for the lender's money, or it all goes to the borrower
- Lender disappears after confirming: ZEC returns at `refundFrom`, and `claimFault` pays the borrower
- Lender disappears without confirming: ZEC returns at `refundFrom`; the deposit stays theirs, since accepting costs nothing and
  must not entitle anybody to it
- Dust sent to the escrow: ignored when spending and when judging whether an escrow is empty
- Lender refuses a repayment to keep ZEC that has risen: borrower keeps principal, recovers the repayment, takes the bond
- Lender reveals `b` late, then races to seize: impossible, since `release` closes a full margin before `seizeFrom`
- Consensus branch ID changes mid-loan: read from the node when signing, never hard-coded
- Non-32-byte preimage: enforced by `SIZE 32` on Zcash and `bytes32` on BNB Chain
- Timestamps past 2038 would need a 5-byte script number: rejected by the contract
- Wallet with non-deterministic signatures would lose keys: checked before first use

## Known limits (to be stated in the README)

- Loan terms and the escrow address are public. What stays private is where the ZEC came from and what else the borrower holds
- No price oracle: a lender carries price risk below the collateral value, and a borrower's compensation is capped by the bond
- On default the lender keeps all the collateral
- Both sides must act inside their windows

## Verification commands

    forge test --root contracts
    npm test
    npm run e2e
    npm run typecheck
    npm run lint
    npm run build
