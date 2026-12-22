// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {PledgeDesk} from "../src/PledgeDesk.sol";
import {TestUSD} from "../src/TestUSD.sol";
import {ZcashScript} from "../src/ZcashScript.sol";

contract PledgeDeskTest is Test {
    uint128 constant P = 500e18;
    uint128 constant I = 20e18;
    uint128 constant BOND = 600e18;
    bytes32 constant A = keccak256("a");
    bytes32 constant B = keccak256("b");
    // sha256 is a precompile call and would use up a vm.prank, so the hashes are computed up front.
    bytes32 immutable HASH_A = sha256(abi.encodePacked(A));
    bytes32 immutable HASH_B = sha256(abi.encodePacked(B));

    TestUSD token;
    PledgeDesk desk;
    address lender = makeAddr("lender");
    address borrower = makeAddr("borrower");
    address stranger = makeAddr("stranger");
    ZcashScript.Key lenderKey = ZcashScript.Key(2, keccak256("lender key"));
    ZcashScript.Key borrowerKey = ZcashScript.Key(3, keccak256("borrower key"));

    function setUp() public {
        vm.warp(1_798_000_000);
        token = new TestUSD();
        desk = new PledgeDesk(token, 2 days, 12 hours, 3 days);
        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? lender : borrower;
            vm.startPrank(who);
            token.mint(10_000e18);
            token.approve(address(desk), type(uint256).max);
            vm.stopPrank();
        }
    }

    function terms() internal pure returns (PledgeDesk.Terms memory) {
        return PledgeDesk.Terms(P, I, BOND, 2e8, 1 days, 30 days);
    }

    function offer() internal returns (uint256) {
        vm.prank(lender);
        return desk.offer(terms(), HASH_B, lenderKey, 7, address(0));
    }

    function toAccepted() internal returns (uint256 id) {
        id = offer();
        vm.prank(borrower);
        desk.accept(id, HASH_A, borrowerKey);
    }

    function toConfirmed() internal returns (uint256 id) {
        id = toAccepted();
        vm.prank(lender);
        desk.confirm(id, keccak256("txid"));
    }

    function toDrawn() internal returns (uint256 id) {
        id = toConfirmed();
        vm.prank(borrower);
        desk.draw(id, A);
    }

    function toRepaid() internal returns (uint256 id) {
        id = toDrawn();
        vm.prank(borrower);
        desk.repay(id);
    }

    function deadlines(uint256 id) internal view returns (PledgeDesk.Deadlines memory) {
        return desk.getLoan(id).deadlines;
    }

    function expectState(uint256 id, PledgeDesk.State state) internal view {
        assertEq(uint8(desk.getLoan(id).state), uint8(state));
    }

    function test_repaidLoan() public {
        uint256 id = toRepaid();
        assertEq(desk.held(id), P + I + BOND);
        vm.expectEmit(address(desk));
        emit PledgeDesk.Released(id, B, P + I + BOND);
        vm.prank(lender);
        desk.release(id, B);

        assertEq(token.balanceOf(lender), 10_000e18 + I);
        assertEq(token.balanceOf(borrower), 10_000e18 - I);
        assertEq(token.balanceOf(address(desk)), 0);
        assertEq(desk.getLoan(id).b, B);
        expectState(id, PledgeDesk.State.Released);
    }

    function test_defaultedLoan() public {
        uint256 id = toDrawn();
        uint32 dueBy = deadlines(id).dueBy;
        vm.warp(dueBy);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooEarly.selector, dueBy));
        vm.prank(lender);
        desk.claimDefault(id);

        vm.warp(dueBy + 1);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooLate.selector, dueBy));
        vm.prank(borrower);
        desk.repay(id);

        vm.prank(lender);
        desk.claimDefault(id);
        assertEq(token.balanceOf(lender), 10_000e18 - P);
        assertEq(token.balanceOf(borrower), 10_000e18 + P);
        assertEq(desk.getLoan(id).a, A);
        expectState(id, PledgeDesk.State.Defaulted);
    }

    function test_lenderWhoIgnoresRepaymentPaysTheBorrower() public {
        uint256 id = toRepaid();
        uint32 releaseBy = deadlines(id).releaseBy;
        vm.warp(releaseBy);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooEarly.selector, releaseBy));
        vm.prank(borrower);
        desk.claimFault(id);

        vm.warp(releaseBy + 1);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooLate.selector, releaseBy));
        vm.prank(lender);
        desk.release(id, B);

        vm.prank(borrower);
        desk.claimFault(id);
        // Repayment refunded, principal kept, bond gained.
        assertEq(token.balanceOf(borrower), 10_000e18 + P + BOND);
        expectState(id, PledgeDesk.State.Faulted);
    }

    function test_lenderCanDeclineByRevealingB() public {
        uint256 id = toAccepted();
        vm.prank(lender);
        desk.release(id, B);
        assertEq(token.balanceOf(lender), 10_000e18);
        assertEq(desk.getLoan(id).b, B);
    }

    function test_undrawnLoanIsReleasedOnlyAfterDrawBy() public {
        uint256 id = toConfirmed();
        uint32 drawBy = deadlines(id).drawBy;
        vm.warp(drawBy);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooEarly.selector, drawBy));
        vm.prank(lender);
        desk.release(id, B);

        vm.warp(drawBy + 1);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooLate.selector, drawBy));
        vm.prank(borrower);
        desk.draw(id, A);
        vm.prank(lender);
        desk.release(id, B);
        assertEq(token.balanceOf(lender), 10_000e18);
    }

    /// Accepting is free, so on its own it must never entitle anybody to the lender's money.
    function test_acceptingAloneNeverCostsTheLenderTheDeposit() public {
        uint256 id = toAccepted();
        uint32 drawBy = deadlines(id).drawBy;
        vm.warp(drawBy + 1);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooLate.selector, drawBy));
        vm.prank(lender);
        desk.confirm(id, 0);

        vm.warp(deadlines(id).refundFrom + 365 days);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.WrongState.selector, PledgeDesk.State.Accepted));
        vm.prank(borrower);
        desk.claimFault(id);
        vm.prank(lender);
        desk.release(id, B);
        assertEq(token.balanceOf(lender), 10_000e18);
        assertEq(desk.getLoan(id).b, B);
    }

    function test_lenderWhoConfirmsAndVanishesPaysTheBorrower() public {
        uint256 id = toConfirmed();
        uint32 releaseBy = deadlines(id).releaseBy;
        vm.warp(releaseBy + 1);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.TooLate.selector, releaseBy));
        vm.prank(lender);
        desk.release(id, B);
        vm.prank(borrower);
        desk.claimFault(id);
        assertEq(token.balanceOf(borrower), 10_000e18 + P + BOND);
    }

    function test_cancel() public {
        uint256 id = offer();
        vm.prank(lender);
        desk.cancel(id);
        assertEq(token.balanceOf(lender), 10_000e18);
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.WrongState.selector, PledgeDesk.State.Cancelled));
        vm.prank(borrower);
        desk.accept(id, A, borrowerKey);
    }

    function test_restrictedOffer() public {
        vm.prank(lender);
        uint256 id = desk.offer(terms(), HASH_B, lenderKey, 7, borrower);
        vm.expectRevert(PledgeDesk.NotBorrower.selector);
        vm.prank(stranger);
        desk.accept(id, A, borrowerKey);
        vm.prank(borrower);
        desk.accept(id, A, borrowerKey);
    }

    function test_onlyThePartiesCanAct() public {
        uint256 id = offer();
        vm.startPrank(stranger);
        vm.expectRevert(PledgeDesk.NotLender.selector);
        desk.cancel(id);
        vm.stopPrank();

        id = toAccepted();
        vm.startPrank(stranger);
        vm.expectRevert(PledgeDesk.NotLender.selector);
        desk.confirm(id, 0);
        vm.expectRevert(PledgeDesk.NotLender.selector);
        desk.release(id, B);
        vm.stopPrank();

        id = toConfirmed();
        vm.startPrank(stranger);
        vm.expectRevert(PledgeDesk.NotBorrower.selector);
        desk.draw(id, A);
        vm.warp(deadlines(id).releaseBy + 1);
        vm.expectRevert(PledgeDesk.NotBorrower.selector);
        desk.claimFault(id);
        vm.stopPrank();

        id = toDrawn();
        vm.startPrank(stranger);
        vm.expectRevert(PledgeDesk.NotBorrower.selector);
        desk.repay(id);
        vm.warp(deadlines(id).dueBy + 1);
        vm.expectRevert(PledgeDesk.NotLender.selector);
        desk.claimDefault(id);
        vm.stopPrank();
    }

    function test_secretsMustMatch() public {
        uint256 id = toConfirmed();
        vm.expectRevert(PledgeDesk.BadSecret.selector);
        vm.prank(borrower);
        desk.draw(id, B);

        id = toRepaid();
        vm.expectRevert(PledgeDesk.BadSecret.selector);
        vm.prank(lender);
        desk.release(id, A);
    }

    function test_badTermsAndKeys() public {
        PledgeDesk.Terms memory t = terms();
        t.principal = 0;
        expectBadOffer(t);
        t = terms();
        t.collateral = 0;
        expectBadOffer(t);
        t = terms();
        t.setupTime = 0;
        expectBadOffer(t);
        t = terms();
        t.term = 0;
        expectBadOffer(t);
        t = terms();
        t.term = type(uint32).max; // past 2038
        expectBadOffer(t);

        vm.startPrank(lender);
        vm.expectRevert(PledgeDesk.BadKey.selector);
        desk.offer(terms(), B, ZcashScript.Key(4, B), 7, address(0));
        vm.expectRevert(PledgeDesk.BadKey.selector);
        desk.offer(terms(), B, ZcashScript.Key(2, 0), 7, address(0));
        vm.expectRevert(PledgeDesk.BadSecret.selector);
        desk.offer(terms(), 0, lenderKey, 7, address(0));
        vm.stopPrank();
    }

    function expectBadOffer(PledgeDesk.Terms memory t) internal {
        vm.expectRevert(PledgeDesk.BadTerms.selector);
        vm.prank(lender);
        desk.offer(t, B, lenderKey, 7, address(0));
    }

    function test_offerNeedsTheFunds() public {
        PledgeDesk.Terms memory t = terms();
        t.principal = 10_000e18;
        vm.expectPartialRevert(IERC20Errors.ERC20InsufficientBalance.selector);
        vm.prank(lender);
        desk.offer(t, B, lenderKey, 7, address(0));
        assertEq(desk.loanCount(), 0);
    }

    function test_deadlinesAreOrderedAndFixedAtAcceptance() public {
        uint256 id = offer();
        vm.warp(block.timestamp + 5 days);
        uint256 accepted = block.timestamp;
        vm.prank(borrower);
        desk.accept(id, HASH_A, borrowerKey);
        PledgeDesk.Deadlines memory d = deadlines(id);
        assertEq(d.drawBy, accepted + 1 days);
        assertEq(d.dueBy, d.drawBy + 30 days);
        assertEq(d.releaseBy, d.dueBy + 2 days);
        assertEq(d.seizeFrom, d.releaseBy + 12 hours);
        assertEq(d.refundFrom, d.seizeFrom + 3 days);
    }

    function test_escrowViews() public {
        uint256 id = offer();
        vm.expectRevert(abi.encodeWithSelector(PledgeDesk.WrongState.selector, PledgeDesk.State.Open));
        desk.escrow(id);
        vm.prank(borrower);
        desk.accept(id, HASH_A, borrowerKey);
        assertEq(desk.escrow(id), ripemd160(abi.encodePacked(sha256(desk.redeemScript(id)))));
    }

    function test_getLoansPages() public {
        offer();
        offer();
        offer();
        assertEq(desk.getLoans(1, 2).length, 2);
        assertEq(desk.getLoans(2, 50).length, 2);
        assertEq(desk.getLoans(4, 10).length, 0);
        assertEq(uint8(desk.getLoans(3, 1)[0].state), uint8(PledgeDesk.State.Open));
    }
}
