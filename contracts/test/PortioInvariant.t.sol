// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Portio} from "../src/Portio.sol";
import {MockUSD} from "./Portio.t.sol";

contract Handler is Test {
    Portio public v; MockUSD public usd;
    address public owner = address(0xA11CE);
    address public agent = address(0xA6E47);
    address public payee = address(0xBEEF);
    address public payee2 = address(0xF00D);
    uint256 constant U = 1e6;

    constructor(Portio v_, MockUSD usd_) { v = v_; usd = usd_; }

    function fund(uint256 a) external { a = bound(a, 0, 200 * U); usd.mint(owner, a); vm.prank(owner); v.fund(agent, a); }
    function withdraw(uint256 a) external { a = bound(a, 0, v.balanceOf(owner, agent)); vm.prank(owner); v.withdraw(agent, a); }
    function pay(uint256 a, bool second) external { a = bound(a, 0, 120 * U); vm.prank(agent); v.pay(owner, second ? payee2 : payee, a); }
    function approveHeld(uint256 id) external {
        id = bound(id, 1, v.nextId() + 1); vm.prank(owner);
        try v.approveHeld(id) {} catch {}
    }
    function rejectHeld(uint256 id) external {
        id = bound(id, 1, v.nextId() + 1); vm.prank(owner);
        try v.rejectHeld(id) {} catch {}
    }
    function revoke(bool on) external { vm.prank(owner); if (on) v.revoke(agent); else v.restore(agent); }
    function warp(uint256 s) external { vm.warp(block.timestamp + bound(s, 0, 2 days)); }
}

contract PortioInvariantTest is Test {
    Portio v; MockUSD usd; Handler h;
    uint256 constant U = 1e6;

    function setUp() public {
        vm.warp(1_800_000_000);
        usd = new MockUSD(); v = new Portio(address(usd)); h = new Handler(v, usd);
        address o = h.owner(); address a = h.agent();
        vm.startPrank(o);
        usd.approve(address(v), type(uint256).max);
        v.setPolicy(a, uint128(100 * U), uint128(10 * U), uint64(block.timestamp + 365 days));
        v.setPayee(a, h.payee(), true);
        v.setPayee(a, h.payee2(), true);
        vm.stopPrank();
        vm.prank(address(h)); usd.approve(address(v), type(uint256).max);
        targetContract(address(h));
    }

    function _reserved() internal view returns (uint256 r) {
        for (uint256 i = 1; i <= v.nextId(); i++) {
            (, , , uint128 amt, bool open) = v.held(i);
            if (open) r += amt;
        }
    }

    /// The vault's token balance always equals unreserved balance plus open held payments.
    function invariant_conservation() public view {
        assertEq(usd.balanceOf(address(v)), v.balanceOf(h.owner(), h.agent()) + _reserved());
    }

    /// Spent-in-window never exceeds the daily cap.
    function invariant_capNeverExceeded() public view {
        Portio.Policy memory p = v.policyOf(h.owner(), h.agent());
        assertLe(p.spentToday, p.dailyCap);
    }
}
