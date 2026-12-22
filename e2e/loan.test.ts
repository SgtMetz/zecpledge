import { bytesToHex, type Hex, parseEther } from 'viem'
import { describe, expect, test } from 'vitest'
import { type Party, World } from '../devnet/world.ts'
import { encodeAddress } from '../sdk/src/address.ts'
import { deskAbi, escrowAddress, type Loan, loanEscrow, loanState, toContractKey, tokenAbi } from '../sdk/src/desk.ts'
import { hash160, type Path, p2pkhScript, p2shScript, redeemScript, scriptSig } from '../sdk/src/script.ts'
import { type SignedTx, spendEscrow } from '../sdk/src/spend.ts'
import { serialize, signInput, type Tx } from '../sdk/src/tx.ts'

const DAY = 86400
const TERMS = {
  principal: parseEther('300'),
  interest: parseEther('6'),
  bond: parseEther('60'),
  collateral: 100_000_000n, // 1 ZEC
  setupTime: 6 * 3600,
  term: 30 * DAY,
}

const LOCKED = /locked until after block time/
const SCRIPT_FAILED = /could not verify a transparent script/

/** One loan between two parties, on two real nodes, with nothing mocked. */
class Scenario {
  readonly world: World
  id = 0n

  constructor(world: World) {
    this.world = world
  }

  /** Lender and borrower agree, and the collateral is locked on Zcash. Returns the funding transaction. */
  async open(): Promise<string> {
    const { world } = this
    const { lender, borrower } = world
    const nonce = 7n
    const lenderKeys = lender.keys('lender', nonce)
    for (const party of [lender, borrower]) await this.mint(party)
    await this.call(lender, 'offer', [
      TERMS,
      hex(lenderKeys.secretHash),
      toContractKey(lenderKeys.publicKey),
      nonce,
      borrower.account.address,
    ])
    this.id = await world.bnb.readContract({ address: world.desk, abi: deskAbi, functionName: 'loanCount' })

    const borrowerKeys = borrower.keys('borrower', this.id)
    await this.call(borrower, 'accept', [this.id, hex(borrowerKeys.secretHash), toContractKey(borrowerKeys.publicKey)])

    // Both sides work out the address themselves and it matches what the contract computed.
    const loan = await this.loan()
    const onChain = await world.bnb.readContract({ address: world.desk, abi: deskAbi, functionName: 'escrow', args: [this.id] })
    expect(escrowAddress(loan, 'test')).toBe(encodeAddress('test', 'p2sh', hexBytes(onChain)))

    const txid = await world.zcash.pay(escrowAddress(loan, 'test'), TERMS.collateral)
    await world.zcash.confirm(await world.now())
    expect(await this.locked()).toBe(TERMS.collateral)
    return txid
  }

  async draw(fundingTxid: string): Promise<void> {
    const { lender, borrower } = this.world
    await this.call(lender, 'confirm', [this.id, `0x${fundingTxid}`])
    await this.call(borrower, 'draw', [this.id, hex(borrower.keys('borrower', this.id).secret)])
  }

  async release(): Promise<void> {
    const { lender } = this.world
    await this.call(lender, 'release', [this.id, hex(lender.keys('lender', (await this.loan()).lenderKeyNonce).secret)])
  }

  call(party: Party, functionName: string, args: unknown[]): Promise<void> {
    return this.world.write(party, this.world.desk, deskAbi, functionName, args)
  }

  private async mint(party: Party): Promise<void> {
    const { world } = this
    await world.write(party, world.token, tokenAbi, 'mint', [parseEther('1000')])
    await world.write(party, world.token, tokenAbi, 'approve', [world.desk, parseEther('1000')])
  }

  loan(): Promise<Loan> {
    const { bnb, desk } = this.world
    return bnb.readContract({ address: desk, abi: deskAbi, functionName: 'getLoan', args: [this.id] })
  }

  async state(): Promise<string> {
    return loanState(await this.loan())
  }

  async locked(): Promise<bigint> {
    const utxos = await this.world.zcash.utxos(escrowAddress(await this.loan(), 'test'))
    return utxos.reduce((sum, u) => sum + u.value, 0n)
  }

  /** Signs a spend of the collateral to the signer's own Zcash address. */
  async spend(privateKey: Uint8Array, publicKey: Uint8Array, path: Path): Promise<SignedTx & { to: string }> {
    const { zcash } = this.world
    const loan = await this.loan()
    const to = encodeAddress('test', 'p2pkh', hash160(publicKey))
    const signed = spendEscrow({
      escrow: loanEscrow(loan),
      path,
      privateKey,
      utxos: await zcash.utxos(escrowAddress(loan, 'test')),
      to,
      network: 'test',
      branchId: (await zcash.info()).branchId,
    })
    return { ...signed, to }
  }

  async borrowerSpend(path: Path) {
    const keys = this.world.borrower.keys('borrower', this.id)
    return this.spend(keys.privateKey, keys.publicKey, path)
  }

  async lenderSpend(path: Path) {
    const keys = this.world.lender.keys('lender', (await this.loan()).lenderKeyNonce)
    return this.spend(keys.privateKey, keys.publicKey, path)
  }

  /** The node takes the spend, mines it, and the coins arrive. */
  async collect(spend: SignedTx & { to: string }): Promise<void> {
    const { zcash } = this.world
    await zcash.broadcast(spend.hex)
    await zcash.confirm(await this.world.now())
    expect(await this.locked()).toBe(0n)
    const received = await zcash.utxos(spend.to)
    expect(received.map((u) => [u.txid, u.value])).toEqual([[spend.txid, TERMS.collateral - spend.fee]])
  }

  /** The node rejects the spend, for the reason the script or the time lock gives. */
  async refused(spend: { hex: string }, reason: RegExp): Promise<void> {
    await expect(this.world.zcash.broadcast(spend.hex)).rejects.toThrow(reason)
  }

  /** The lender's seizure with the transaction's own lock time removed, so that only the script stands in the way. */
  async unlockedSeizure(a: Uint8Array): Promise<{ hex: string }> {
    const { zcash, lender } = this.world
    const loan = await this.loan()
    const keys = lender.keys('lender', loan.lenderKeyNonce)
    const redeem = redeemScript(loanEscrow(loan))
    const [coin] = await zcash.utxos(escrowAddress(loan, 'test'))
    const tx: Tx = {
      branchId: (await zcash.info()).branchId,
      lockTime: 0,
      expiryHeight: 0,
      inputs: [{ ...coin!, sequence: 0xfffffffe, scriptPubKey: p2shScript(hash160(redeem)), scriptSig: new Uint8Array() }],
      outputs: [{ value: coin!.value - 50_000n, script: p2pkhScript(hash160(keys.publicKey)) }],
    }
    tx.inputs[0]!.scriptSig = scriptSig({ kind: 'defaulted', a }, signInput(tx, 0, keys.privateKey), redeem)
    return { hex: Buffer.from(serialize(tx)).toString('hex') }
  }
}

const hex = (bytes: Uint8Array): Hex => bytesToHex(bytes)
const hexBytes = (value: Hex) => Uint8Array.from(Buffer.from(value.slice(2), 'hex'))

function scenario(name: string, run: (s: Scenario, world: World) => Promise<void>): void {
  test.concurrent(name, async () => {
    // The clock starts far enough back to run a whole loan, since Zcash refuses blocks from the future.
    const world = await World.start({ time: Math.floor(Date.now() / 1000) - 60 * DAY })
    try {
      await run(new Scenario(world), world)
    } finally {
      await world.stop()
    }
  })
}

describe('a loan across BNB Chain and Zcash', () => {
  scenario('repaid: the lender collects the money, which hands the borrower the ZEC', async (s, world) => {
    const { lender, borrower } = world
    await s.draw(await s.open())
    expect(await world.balance(borrower)).toBe(parseEther('1300'))

    // b is still secret, so the borrower cannot take the ZEC and keep the money.
    await s.refused(await s.borrowerSpend({ kind: 'returned', b: borrower.keys('borrower', s.id).secret }), SCRIPT_FAILED)
    // a is public now, but the lender cannot seize before the time lock, even by lying about the time.
    const a = hexBytes((await s.loan()).a)
    await s.refused(await s.lenderSpend({ kind: 'defaulted', a }), LOCKED)
    await s.refused(await s.unlockedSeizure(a), SCRIPT_FAILED)

    await world.warp((await s.loan()).deadlines.dueBy - DAY)
    await s.call(borrower, 'repay', [s.id])
    await s.release()
    expect(await world.balance(lender)).toBe(parseEther('1006'))
    expect(await world.balance(borrower)).toBe(parseEther('994'))
    expect(await world.balance(world.desk)).toBe(0n)

    // The lender knows b as well, but not the borrower's key.
    const b = hexBytes((await s.loan()).b)
    await s.refused(await s.lenderSpend({ kind: 'returned', b }), SCRIPT_FAILED)
    await s.collect(await s.borrowerSpend({ kind: 'returned', b }))
  })

  scenario('defaulted: the lender seizes the ZEC, and only once the time lock opens', async (s, world) => {
    const { lender, borrower } = world
    await s.draw(await s.open())
    const { deadlines } = await s.loan()

    await expect(s.call(lender, 'claimDefault', [s.id])).rejects.toThrow('TooEarly')
    await world.warp(deadlines.dueBy + 60)
    await expect(s.call(borrower, 'repay', [s.id])).rejects.toThrow('TooLate')
    await s.call(lender, 'claimDefault', [s.id])
    expect(await world.balance(lender)).toBe(parseEther('700'))
    expect(await world.balance(borrower)).toBe(parseEther('1300'))

    const seize = await s.lenderSpend({ kind: 'defaulted', a: hexBytes((await s.loan()).a) })
    await world.warp(deadlines.seizeFrom - 600)
    await s.refused(seize, LOCKED)
    await world.warp(deadlines.seizeFrom + 60)
    // The borrower's own refund is still locked.
    await s.refused(await s.borrowerSpend({ kind: 'undrawn' }), LOCKED)
    await s.collect(seize)
  })

  scenario('never drawn: the lender withdraws, which returns the ZEC at once', async (s, world) => {
    const { lender, borrower } = world
    const funding = await s.open()
    await s.call(lender, 'confirm', [s.id, `0x${funding}`])
    await expect(s.release()).rejects.toThrow('TooEarly')

    await world.warp((await s.loan()).deadlines.drawBy + 60)
    await expect(s.call(borrower, 'draw', [s.id, hex(borrower.keys('borrower', s.id).secret)])).rejects.toThrow('TooLate')
    await s.release()
    expect(await world.balance(lender)).toBe(parseEther('1000'))
    await s.collect(await s.borrowerSpend({ kind: 'returned', b: hexBytes((await s.loan()).b) }))
  })

  scenario('lender backs out after the ZEC is locked: the borrower gets it straight back', async (s, world) => {
    await s.open()
    await s.release()
    expect(await world.balance(world.lender)).toBe(parseEther('1000'))
    await s.collect(await s.borrowerSpend({ kind: 'returned', b: hexBytes((await s.loan()).b) }))
  })

  scenario('lender vanishes after repayment: the borrower keeps the money, the bond and the ZEC', async (s, world) => {
    const { lender, borrower } = world
    await s.draw(await s.open())
    await s.call(borrower, 'repay', [s.id])
    const { deadlines } = await s.loan()

    await expect(s.call(borrower, 'claimFault', [s.id])).rejects.toThrow('TooEarly')
    await world.warp(deadlines.releaseBy + 60)
    // Too late to collect, so there is no longer any reason to reveal b and then race for the ZEC.
    await expect(s.release()).rejects.toThrow('TooLate')
    await s.call(borrower, 'claimFault', [s.id])
    expect(await world.balance(borrower)).toBe(parseEther('1360'))
    expect(await world.balance(lender)).toBe(parseEther('640'))

    const refund = await s.borrowerSpend({ kind: 'undrawn' })
    await world.warp(deadlines.refundFrom - 600)
    await s.refused(refund, LOCKED)
    await world.warp(deadlines.refundFrom + 60)
    await s.collect(refund)
  })

  scenario('lender never answers: the borrower gets the ZEC back, but not the money of somebody who only slept', async (s, world) => {
    const { lender, borrower } = world
    await s.open()
    const { deadlines } = await s.loan()
    await world.warp(deadlines.releaseBy + 60)
    await expect(s.call(borrower, 'claimFault', [s.id])).rejects.toThrow('WrongState')
    const refund = await s.borrowerSpend({ kind: 'undrawn' })
    await s.refused(refund, LOCKED)
    await world.warp(deadlines.refundFrom + 60)
    await s.collect(refund)
    await s.release()
    expect(await world.balance(lender)).toBe(parseEther('1000'))
  })
})
