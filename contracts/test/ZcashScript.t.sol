// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ZcashScript} from "../src/ZcashScript.sol";

contract ZcashScriptTest is Test {
    /// The same inputs and hash are asserted in sdk/test/escrow.test.ts
    function test_matchesSdk() public pure {
        bytes memory script = ZcashScript.redeemScript(
            bytes32(uint256(0xaa) * (type(uint256).max / 255)),
            bytes32(uint256(0xbb) * (type(uint256).max / 255)),
            ZcashScript.Key(2, bytes32(uint256(0x11) * (type(uint256).max / 255))),
            ZcashScript.Key(3, bytes32(uint256(0x22) * (type(uint256).max / 255))),
            1_800_000_000,
            1_800_100_000
        );
        assertLe(script.length, 520);
        assertEq(ZcashScript.hash160(script), bytes20(hex"6c11d1ff89726bda6acad12c4a6a853f6b01ab0b"));
    }
}
