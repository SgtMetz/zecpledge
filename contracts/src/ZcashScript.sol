// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Builds the Zcash P2SH redeem script that holds a loan's collateral.
library ZcashScript {
    struct Key {
        uint8 prefix; // 2 or 3
        bytes32 x;
    }

    /// @dev Times must be in [2^24, 2^31) so that their script encoding is a minimal 4-byte push.
    function redeemScript(
        bytes32 hashA,
        bytes32 hashB,
        Key memory borrower,
        Key memory lender,
        uint32 seizeFrom,
        uint32 refundFrom
    ) internal pure returns (bytes memory) {
        return bytes.concat(
            // OP_IF: collateral returned. Borrower signature + lender secret.
            hex"63",
            _hashlock(hashB),
            _push(borrower),
            // OP_ELSE OP_IF: loan defaulted. Lender signature + borrower secret, after seizeFrom.
            hex"6763",
            _timelock(seizeFrom),
            _hashlock(hashA),
            _push(lender),
            // OP_ELSE: principal never drawn. Borrower signature, after refundFrom.
            hex"67",
            _timelock(refundFrom),
            _push(borrower),
            // OP_ENDIF OP_ENDIF OP_CHECKSIG
            hex"6868ac"
        );
    }

    function hash160(bytes memory script) internal pure returns (bytes20) {
        return ripemd160(abi.encodePacked(sha256(script)));
    }

    /// @dev OP_SIZE 32 OP_EQUALVERIFY OP_SHA256 <hash> OP_EQUALVERIFY
    function _hashlock(bytes32 hash) private pure returns (bytes memory) {
        return abi.encodePacked(hex"82012088a820", hash, hex"88");
    }

    /// @dev <time, little endian> OP_CHECKLOCKTIMEVERIFY OP_DROP
    function _timelock(uint32 t) private pure returns (bytes memory) {
        return abi.encodePacked(hex"04", uint8(t), uint8(t >> 8), uint8(t >> 16), uint8(t >> 24), hex"b175");
    }

    function _push(Key memory key) private pure returns (bytes memory) {
        return abi.encodePacked(hex"21", key.prefix, key.x);
    }
}
