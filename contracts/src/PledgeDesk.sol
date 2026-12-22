// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ZcashScript} from "./ZcashScript.sol";

/// @title PledgeDesk
/// @notice Fixed-term stablecoin loans against native ZEC that never leaves Zcash.
///
/// The collateral sits in a Zcash P2SH output. Two secrets tie it to this contract:
///   a, held by the borrower. Drawing the principal reveals it, which lets the lender seize the ZEC after a default.
///   b, held by the lender. Taking money out reveals it, which lets the borrower collect the ZEC.
///
/// Once a loan is accepted, the lender can only withdraw by revealing b, unless the borrower drew the principal
/// and did not repay in time. A lender who has confirmed the collateral must do so by releaseBy, or forfeits
/// everything held for the loan. Before that, a is still secret and the ZEC is safe, so there is nothing to forfeit.
///
/// The token must be a plain ERC-20 without transfer fees or rebasing. There is no owner and no upgrade path.
contract PledgeDesk {
    using SafeERC20 for IERC20;
    using ZcashScript for bytes;

    enum State {
        None,
        Open,
        Accepted,
        Confirmed,
        Drawn,
        Repaid,
        Released, // b revealed, lender paid
        Defaulted, // bond returned, lender may seize the ZEC
        Faulted, // lender missed releaseBy, borrower paid
        Cancelled
    }

    struct Terms {
        uint128 principal;
        uint128 interest;
        uint128 bond; // lender's deposit, paid to the borrower if the lender does not release
        uint64 collateral; // zatoshis
        uint32 setupTime; // accept to drawBy: fund the escrow, confirm it, draw
        uint32 term; // drawBy to dueBy
    }

    struct Deadlines {
        uint32 drawBy;
        uint32 dueBy;
        uint32 releaseBy;
        uint32 seizeFrom; // enforced on Zcash
        uint32 refundFrom; // enforced on Zcash
    }

    struct Loan {
        State state;
        address lender;
        address borrower; // before acceptance: the only address allowed to accept, or zero for anyone
        Terms terms;
        Deadlines deadlines;
        bytes32 hashA;
        bytes32 hashB;
        ZcashScript.Key borrowerKey;
        ZcashScript.Key lenderKey;
        uint64 lenderKeyNonce; // lets the lender derive their Zcash key and b again
        bytes32 a;
        bytes32 b;
        bytes32 fundingTxid; // as reported by the lender, in display byte order
    }

    IERC20 public immutable token;
    /// @notice How long the lender has to release after dueBy.
    uint32 public immutable releaseWindow;
    /// @notice Gap between releaseBy and seizeFrom. Covers clock drift between the chains and the time the borrower
    /// needs to get a Zcash transaction mined.
    uint32 public immutable safetyMargin;
    /// @notice How long the lender has to seize the collateral before the borrower could refund it.
    uint32 public immutable seizeWindow;

    uint256 public loanCount;
    mapping(uint256 id => Loan) private _loans;

    event Offered(uint256 indexed id, address indexed lender, address indexed onlyBorrower);
    event Cancelled(uint256 indexed id);
    event Accepted(uint256 indexed id, address indexed borrower, bytes20 escrow);
    event Confirmed(uint256 indexed id, bytes32 fundingTxid);
    event Drawn(uint256 indexed id, bytes32 a);
    event Repaid(uint256 indexed id);
    event Released(uint256 indexed id, bytes32 b, uint256 paid);
    event Defaulted(uint256 indexed id);
    event Faulted(uint256 indexed id, uint256 paid);

    error WrongState(State state);
    error NotLender();
    error NotBorrower();
    error BadTerms();
    error BadKey();
    error BadSecret();
    error TooEarly(uint256 opensAt);
    error TooLate(uint256 closedAt);

    constructor(IERC20 token_, uint32 releaseWindow_, uint32 safetyMargin_, uint32 seizeWindow_) {
        if (releaseWindow_ == 0 || safetyMargin_ == 0 || seizeWindow_ == 0) revert BadTerms();
        token = token_;
        releaseWindow = releaseWindow_;
        safetyMargin = safetyMargin_;
        seizeWindow = seizeWindow_;
    }

    /// @notice Lender deposits principal + bond and publishes sha256(b).
    /// @param onlyBorrower the single address that may accept, or zero for anyone
    function offer(
        Terms calldata terms,
        bytes32 hashB,
        ZcashScript.Key calldata lenderKey,
        uint64 lenderKeyNonce,
        address onlyBorrower
    ) external returns (uint256 id) {
        if (terms.principal == 0 || terms.collateral == 0 || terms.setupTime == 0 || terms.term == 0) revert BadTerms();
        if (hashB == 0) revert BadSecret();
        _checkKey(lenderKey);
        _deadlines(terms); // reverts on terms that could never be accepted

        id = ++loanCount;
        Loan storage loan = _loans[id];
        loan.state = State.Open;
        loan.lender = msg.sender;
        loan.borrower = onlyBorrower;
        loan.terms = terms;
        loan.hashB = hashB;
        loan.lenderKey = lenderKey;
        loan.lenderKeyNonce = lenderKeyNonce;

        emit Offered(id, msg.sender, onlyBorrower);
        token.safeTransferFrom(msg.sender, address(this), uint256(terms.principal) + terms.bond);
    }

    /// @notice Lender withdraws an offer nobody has accepted.
    function cancel(uint256 id) external {
        Loan storage loan = _loans[id];
        _only(loan, State.Open);
        _onlyLender(loan);
        loan.state = State.Cancelled;
        emit Cancelled(id);
        token.safeTransfer(msg.sender, uint256(loan.terms.principal) + loan.terms.bond);
    }

    /// @notice Borrower takes the offer. This fixes every deadline and the Zcash escrow address.
    /// Send the collateral to that address only after this transaction is final.
    function accept(uint256 id, bytes32 hashA, ZcashScript.Key calldata borrowerKey) external {
        Loan storage loan = _loans[id];
        _only(loan, State.Open);
        if (loan.borrower != address(0) && loan.borrower != msg.sender) revert NotBorrower();
        if (hashA == 0) revert BadSecret();
        _checkKey(borrowerKey);

        loan.state = State.Accepted;
        loan.borrower = msg.sender;
        loan.hashA = hashA;
        loan.borrowerKey = borrowerKey;
        loan.deadlines = _deadlines(loan.terms);
        emit Accepted(id, msg.sender, _redeemScript(loan).hash160());
    }

    /// @notice Lender states that the collateral is on Zcash. The lender alone bears the risk of being wrong.
    function confirm(uint256 id, bytes32 fundingTxid) external {
        Loan storage loan = _loans[id];
        _only(loan, State.Accepted);
        _onlyLender(loan);
        _notAfter(loan.deadlines.drawBy);
        loan.state = State.Confirmed;
        loan.fundingTxid = fundingTxid;
        emit Confirmed(id, fundingTxid);
    }

    /// @notice Borrower takes the principal, revealing a.
    function draw(uint256 id, bytes32 a) external {
        Loan storage loan = _loans[id];
        _only(loan, State.Confirmed);
        _onlyBorrower(loan);
        _notAfter(loan.deadlines.drawBy);
        _checkSecret(a, loan.hashA);
        loan.state = State.Drawn;
        loan.a = a;
        emit Drawn(id, a);
        token.safeTransfer(msg.sender, loan.terms.principal);
    }

    /// @notice Borrower deposits principal + interest. The lender collects it by revealing b.
    function repay(uint256 id) external {
        Loan storage loan = _loans[id];
        _only(loan, State.Drawn);
        _onlyBorrower(loan);
        _notAfter(loan.deadlines.dueBy);
        loan.state = State.Repaid;
        emit Repaid(id);
        token.safeTransferFrom(msg.sender, address(this), uint256(loan.terms.principal) + loan.terms.interest);
    }

    /// @notice Lender reveals b, freeing the collateral, and is paid everything held for the loan.
    /// Works until releaseBy on a repaid loan and on one the borrower did not draw in time, and at any time on one
    /// that was never confirmed.
    function release(uint256 id, bytes32 b) external {
        Loan storage loan = _loans[id];
        State state = loan.state;
        _onlyLender(loan);
        if (state == State.Confirmed || state == State.Repaid) {
            if (state == State.Confirmed) _notBefore(loan.deadlines.drawBy);
            _notAfter(loan.deadlines.releaseBy);
        } else if (state != State.Accepted) {
            revert WrongState(state);
        }
        _checkSecret(b, loan.hashB);

        uint256 paid = _held(loan);
        loan.state = State.Released;
        loan.b = b;
        emit Released(id, b, paid);
        token.safeTransfer(msg.sender, paid);
    }

    /// @notice Borrower drew the principal and missed dueBy: the lender gets the bond back. The ZEC is claimed on
    /// Zcash, from seizeFrom, with the lender's key and a.
    function claimDefault(uint256 id) external {
        Loan storage loan = _loans[id];
        _only(loan, State.Drawn);
        _onlyLender(loan);
        _notBefore(loan.deadlines.dueBy);
        loan.state = State.Defaulted;
        emit Defaulted(id);
        token.safeTransfer(msg.sender, loan.terms.bond);
    }

    /// @notice Lender confirmed the collateral but never revealed b: the borrower is paid everything held for the loan.
    function claimFault(uint256 id) external {
        Loan storage loan = _loans[id];
        State state = loan.state;
        if (state != State.Confirmed && state != State.Repaid) revert WrongState(state);
        _onlyBorrower(loan);
        _notBefore(loan.deadlines.releaseBy);

        uint256 paid = _held(loan);
        loan.state = State.Faulted;
        emit Faulted(id, paid);
        token.safeTransfer(msg.sender, paid);
    }

    function getLoan(uint256 id) external view returns (Loan memory) {
        return _loans[id];
    }

    /// @notice Up to `count` loans starting at `from`, for front ends.
    function getLoans(uint256 from, uint256 count) external view returns (Loan[] memory page) {
        uint256 end = loanCount + 1;
        if (from >= end) return page;
        if (count > end - from) count = end - from;
        page = new Loan[](count);
        for (uint256 i; i < count; ++i) {
            page[i] = _loans[from + i];
        }
    }

    /// @notice Tokens this contract holds for a loan right now.
    function held(uint256 id) external view returns (uint256) {
        return _held(_loans[id]);
    }

    /// @notice The Zcash redeem script for an accepted loan.
    function redeemScript(uint256 id) external view returns (bytes memory) {
        return _redeemScript(_accepted(id));
    }

    /// @notice hash160 of the redeem script: the payload of the Zcash P2SH address that receives the collateral.
    function escrow(uint256 id) external view returns (bytes20) {
        return _redeemScript(_accepted(id)).hash160();
    }

    function _held(Loan storage loan) private view returns (uint256) {
        State state = loan.state;
        Terms storage terms = loan.terms;
        if (state == State.Open || state == State.Accepted || state == State.Confirmed) {
            return uint256(terms.principal) + terms.bond;
        }
        if (state == State.Drawn) return terms.bond;
        if (state == State.Repaid) return uint256(terms.principal) + terms.interest + terms.bond;
        return 0;
    }

    function _deadlines(Terms memory terms) private view returns (Deadlines memory d) {
        uint256 drawBy = block.timestamp + terms.setupTime;
        uint256 dueBy = drawBy + terms.term;
        uint256 releaseBy = dueBy + releaseWindow;
        uint256 seizeFrom = releaseBy + safetyMargin;
        uint256 refundFrom = seizeFrom + seizeWindow;
        // Zcash script numbers are signed, so later times would need a 5-byte push.
        if (refundFrom > uint256(uint32(type(int32).max))) revert BadTerms();
        // forge-lint: disable-next-line(unsafe-typecast)
        d = Deadlines(uint32(drawBy), uint32(dueBy), uint32(releaseBy), uint32(seizeFrom), uint32(refundFrom));
    }

    function _accepted(uint256 id) private view returns (Loan storage loan) {
        loan = _loans[id];
        if (loan.hashA == 0) revert WrongState(loan.state);
    }

    function _redeemScript(Loan storage loan) private view returns (bytes memory) {
        return ZcashScript.redeemScript(
            loan.hashA,
            loan.hashB,
            loan.borrowerKey,
            loan.lenderKey,
            loan.deadlines.seizeFrom,
            loan.deadlines.refundFrom
        );
    }

    function _only(Loan storage loan, State state) private view {
        if (loan.state != state) revert WrongState(loan.state);
    }

    function _onlyLender(Loan storage loan) private view {
        if (msg.sender != loan.lender) revert NotLender();
    }

    function _onlyBorrower(Loan storage loan) private view {
        if (msg.sender != loan.borrower) revert NotBorrower();
    }

    function _notAfter(uint256 time) private view {
        if (block.timestamp > time) revert TooLate(time);
    }

    function _notBefore(uint256 time) private view {
        if (block.timestamp <= time) revert TooEarly(time);
    }

    function _checkSecret(bytes32 secret, bytes32 hash) private pure {
        if (sha256(abi.encodePacked(secret)) != hash) revert BadSecret();
    }

    function _checkKey(ZcashScript.Key calldata key) private pure {
        if ((key.prefix != 2 && key.prefix != 3) || key.x == 0) revert BadKey();
    }
}
