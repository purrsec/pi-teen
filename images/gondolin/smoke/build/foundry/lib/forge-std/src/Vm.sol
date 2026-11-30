// SPDX-License-Identifier: MIT
// Minimal offline forge-std Vm shim.
pragma solidity ^0.8.0;

interface Vm {
    function addr(uint256 privateKey) external returns (address);
    function toString(address value) external returns (string memory);
    function toString(uint256 value) external returns (string memory);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function prank(address) external;
    function deal(address who, uint256 amount) external;
}
