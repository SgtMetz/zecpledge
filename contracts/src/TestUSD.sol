// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Free-to-mint stand-in for BSC-USD (18 decimals). Testnets and local chains only.
contract TestUSD is ERC20("Test USD", "tUSD") {
    uint256 public constant MAX_MINT = 10_000e18;

    error TooMuch();

    function mint(uint256 amount) external {
        if (amount > MAX_MINT) revert TooMuch();
        _mint(msg.sender, amount);
    }
}
