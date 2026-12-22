// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {PledgeDesk} from "../src/PledgeDesk.sol";
import {TestUSD} from "../src/TestUSD.sol";
import {ZcashScript} from "../src/ZcashScript.sol";

/// Walks loans through random valid steps and tracks who took money out, and how.
contract Handler is Test {
    PledgeDesk public desk;
    TestUSD public token;
    address public lender = makeAddr("lender");
    address public borrower = makeAddr("borrower");
    mapping(uint256 id => uint256) public lenderTook;
    mapping(uint256 id => uint256) public borrowerTook;
    mapping(uint256 id => bool) public confirmed;

    constructor(PledgeDesk desk_, TestUSD token_) {
        desk = desk_;
        token = token_;
        vm.prank(lender);
        token.approve(address(desk), type(uint256).max);
        vm.prank(borrower);
        token.approve(address(desk), type(uint256).max);
    }

    function secret(bytes1 who, uint256 id) public pure returns (bytes32) {
        return keccak256(abi.encode(who, id));
    }

    function offer(uint96 principal, uint96 interest, uint96 bond) external {
        PledgeDesk.Terms memory t = PledgeDesk.Terms(
            uint128(bound(principal, 1, 1e24)),
            uint128(bound(interest, 0, 1e24)),
            uint128(bound(bond, 0, 1e24)),
            1,
            1 days,
            7 days
        );
        deal(address(token), lender, uint256(t.principal) + t.bond);
        uint256 id = desk.loanCount() + 1;
        bytes32 hashB = sha256(abi.encodePacked(secret("b", id)));
        vm.prank(lender);
        desk.offer(t, hashB, ZcashScript.Key(2, bytes32(id)), 0, address(0));
    }

    /// Moves one loan up to five transitions forward, so that late states are common.
    function walk(uint256 seed, uint256 choices, uint256 steps) external {
        uint256 count = desk.loanCount();
        if (count == 0) return;
        uint256 id = bound(seed, 1, count);
        steps = bound(steps, 1, 5);
        for (uint256 i; i < steps; ++i) {
            _step(id, choices >> i);
        }
    }

    function _step(uint256 id, uint256 choice) private {
        PledgeDesk.Loan memory loan = desk.getLoan(id);
        PledgeDesk.State s = loan.state;
        uint256 t = block.timestamp;
        bool other = choice % 2 == 1;

        if (s == PledgeDesk.State.Open) {
            if (other) return _lender(id, abi.encodeCall(desk.cancel, (id)));
            return _borrower(
                id,
                abi.encodeCall(
                    desk.accept, (id, sha256(abi.encodePacked(secret("a", id))), ZcashScript.Key(3, bytes32(id)))
                )
            );
        }
        bool canRelease = t <= loan.deadlines.releaseBy;
        bytes memory release = abi.encodeCall(desk.release, (id, secret("b", id)));
        if (s == PledgeDesk.State.Accepted) {
            if (other || t > loan.deadlines.drawBy) return _lender(id, release);
            confirmed[id] = true;
            return _lender(id, abi.encodeCall(desk.confirm, (id, 0)));
        }
        if (s == PledgeDesk.State.Confirmed) {
            if (!canRelease) return _borrower(id, abi.encodeCall(desk.claimFault, (id)));
            if (t > loan.deadlines.drawBy) return _lender(id, release);
            return _borrower(id, abi.encodeCall(desk.draw, (id, secret("a", id))));
        }
        if (s == PledgeDesk.State.Drawn) {
            if (t > loan.deadlines.dueBy) return _lender(id, abi.encodeCall(desk.claimDefault, (id)));
            deal(address(token), borrower, uint256(loan.terms.principal) + loan.terms.interest);
            return _borrower(id, abi.encodeCall(desk.repay, (id)));
        }
        if (s == PledgeDesk.State.Repaid) {
            if (!canRelease) return _borrower(id, abi.encodeCall(desk.claimFault, (id)));
            return _lender(id, release);
        }
    }

    function wait_(uint256 time) external {
        vm.warp(block.timestamp + bound(time, 1 hours, 4 days));
    }

    function _lender(uint256 id, bytes memory data) private {
        uint256 before = token.balanceOf(lender);
        _call(lender, data);
        lenderTook[id] += token.balanceOf(lender) - before;
    }

    function _borrower(uint256 id, bytes memory data) private {
        uint256 before = token.balanceOf(borrower);
        _call(borrower, data);
        uint256 afterwards = token.balanceOf(borrower);
        if (afterwards > before) borrowerTook[id] += afterwards - before;
    }

    function _call(address who, bytes memory data) private {
        vm.prank(who);
        (bool ok, bytes memory err) = address(desk).call(data);
        if (!ok) assembly { revert(add(err, 32), mload(err)) }
    }
}

contract PledgeDeskInvariantTest is Test {
    PledgeDesk desk;
    TestUSD token;
    Handler handler;

    function setUp() public {
        vm.warp(1_798_000_000);
        token = new TestUSD();
        desk = new PledgeDesk(token, 2 days, 12 hours, 3 days);
        handler = new Handler(desk, token);
        targetContract(address(handler));
    }

    /// Guards against a handler that never gets anywhere.
    function test_handlerReachesEveryOutcome() public {
        for (uint256 i; i < 400; ++i) {
            uint256 r = uint256(keccak256(abi.encode(i)));
            if (i % 5 == 0) handler.offer(uint96(r), uint96(r >> 96), uint96(r >> 160));
            else if (i % 7 == 0) handler.wait_(r);
            else handler.walk(r, r >> 8, r >> 16);
        }
        uint256 seen;
        for (uint256 id = 1; id <= desk.loanCount(); ++id) {
            seen |= 1 << uint8(desk.getLoan(id).state);
        }
        for (
            PledgeDesk.State s = PledgeDesk.State.Released;
            s < PledgeDesk.State.Cancelled;
            s = PledgeDesk.State(uint8(s) + 1)
        ) {
            assertTrue(seen & (1 << uint8(s)) != 0, "outcome never reached");
        }
        assertTrue(seen & (1 << uint8(PledgeDesk.State.Cancelled)) != 0, "cancel never reached");
        invariant_solvent();
        invariant_lenderPaidOnlyForReleasingOrAfterDefault();
        invariant_borrowerPaidOnlyAfterConfirmation();
        invariant_aIsPublicOnlyIfPrincipalWasPaid();
    }

    /// The desk holds exactly what it owes, loan by loan.
    function invariant_solvent() public view {
        uint256 owed;
        for (uint256 id = 1; id <= desk.loanCount(); ++id) {
            owed += desk.held(id);
        }
        assertEq(token.balanceOf(address(desk)), owed);
    }

    /// Once a loan was accepted, the lender is paid only if b is public or the borrower drew and defaulted.
    function invariant_lenderPaidOnlyForReleasingOrAfterDefault() public view {
        for (uint256 id = 1; id <= desk.loanCount(); ++id) {
            if (handler.lenderTook(id) == 0) continue;
            PledgeDesk.Loan memory loan = desk.getLoan(id);
            if (loan.state == PledgeDesk.State.Cancelled) {
                assertEq(loan.hashA, 0);
            } else if (loan.state == PledgeDesk.State.Defaulted) {
                assertTrue(loan.a != 0 && loan.b == 0);
                assertEq(handler.lenderTook(id), loan.terms.bond);
            } else {
                assertEq(uint8(loan.state), uint8(PledgeDesk.State.Released));
                assertEq(sha256(abi.encodePacked(loan.b)), loan.hashB);
            }
        }
    }

    /// The borrower is paid only by drawing, or because the lender confirmed the ZEC and then let releaseBy pass.
    function invariant_borrowerPaidOnlyAfterConfirmation() public view {
        for (uint256 id = 1; id <= desk.loanCount(); ++id) {
            if (handler.borrowerTook(id) != 0) assertTrue(handler.confirmed(id));
        }
    }

    /// The lender can seize ZEC only with a, and a is public only if the borrower received the principal.
    function invariant_aIsPublicOnlyIfPrincipalWasPaid() public view {
        for (uint256 id = 1; id <= desk.loanCount(); ++id) {
            PledgeDesk.Loan memory loan = desk.getLoan(id);
            if (loan.a != 0) assertGe(handler.borrowerTook(id), loan.terms.principal);
        }
    }
}
