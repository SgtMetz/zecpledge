// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {PledgeDesk} from "../src/PledgeDesk.sol";
import {TestUSD} from "../src/TestUSD.sol";

/// @notice Deploys a desk with a free-mint test token. For test networks only.
contract Deploy is Script {
    function run() external returns (TestUSD token, PledgeDesk desk) {
        vm.startBroadcast();
        token = new TestUSD();
        desk = new PledgeDesk(token, 2 days, 1 days, 14 days);
        vm.stopBroadcast();
    }
}
