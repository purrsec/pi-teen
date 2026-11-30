// SPDX-License-Identifier: MIT
// Minimal offline forge-std shim (stand-in for foundry-rs/forge-std).
pragma solidity ^0.8.0;

contract Test {
    // Minimal assertion helpers compatible with forge test expectations.
    function assertTrue(bool cond, string memory msg) internal pure {
        require(cond, msg);
    }

    function assertTrue(bool cond) internal pure {
        require(cond, "assertion failed");
    }

    function assertFalse(bool cond) internal pure {
        require(!cond, "assertion failed");
    }

    function assertEq(uint256 a, uint256 b) internal pure {
        require(a == b, "assertEq failed");
    }

    function assertEq(uint256 a, uint256 b, string memory msg) internal pure {
        require(a == b, msg);
    }

    function assertEq(address a, address b) internal pure {
        require(a == b, "assertEq failed");
    }

    function assertEq(bytes32 a, bytes32 b) internal pure {
        require(a == b, "assertEq failed");
    }

    function assertEq(string memory a, string memory b) internal pure {
        require(keccak256(bytes(a)) == keccak256(bytes(b)), "assertEq failed");
    }

    function assertGt(uint256 a, uint256 b) internal pure {
        require(a > b, "assertGt failed");
    }

    function assertLt(uint256 a, uint256 b) internal pure {
        require(a < b, "assertLt failed");
    }

    function expectRevert() internal pure {}
    function expectRevert(bytes4 sel) internal pure { sel; }

    function assume(bool cond) internal pure {
        require(cond, "assumption failed");
    }
}
