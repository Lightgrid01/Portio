// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {Portio} from "../src/Portio.sol";

contract MockUSD {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external virtual returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract EvilToken is MockUSD {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Portio vault;
    address o; address a; address p;
    bool armed; bool public attempted; bool public reentered;
    function setVault(Portio v) external { vault = v; }
    function arm(address o_, address a_, address p_) external { o = o_; a = a_; p = p_; armed = true; }
    function transfer(address to, uint256 amt) external override returns (bool) {
        if (armed) {
            armed = false; attempted = true;
            vm.prank(o);
            (bool ok1,) = address(vault).call(abi.encodeCall(Portio.withdraw, (a, 1)));
            vm.prank(a);
            (bool ok2,) = address(vault).call(abi.encodeCall(Portio.pay, (o, p, 1)));
            if (ok1 || ok2) reentered = true;
        }
        balanceOf[msg.sender] -= amt; balanceOf[to] += amt; return true;
    }
}

contract PortioTest is Test {
    Portio vault;
    MockUSD usd;
    address owner = address(0xA11CE);
    address agent = address(0xA6E47);
    address payee = address(0xBEEF);
    address stranger = address(0xBAD);
    uint256 constant U = 1e6; // tUSD8 has 6 decimals

    event Decision(uint256 indexed id, address indexed owner, address indexed agent, address to, uint256 amount, Portio.Status status, Portio.Reason reason);

    function setUp() public {
        vm.warp(1_800_000_000);
        usd = new MockUSD();
        vault = new Portio(address(usd));
        usd.mint(owner, 1_000 * U);
        vm.startPrank(owner);
        usd.approve(address(vault), type(uint256).max);
        vault.setPolicy(agent, uint128(100 * U), uint128(10 * U), uint64(block.timestamp + 20 days));
        vault.setPayee(agent, payee, true);
        vault.fund(agent, 100 * U);
        vm.stopPrank();
    }

    function test_approvesSmallPayment() public {
        vm.expectEmit(true, true, true, true);
        emit Decision(1, owner, agent, payee, 4 * U, Portio.Status.Approved, Portio.Reason.None);
        vm.prank(agent);
        (, Portio.Status s,) = vault.pay(owner, payee, 4 * U);
        assertEq(uint8(s), uint8(Portio.Status.Approved));
        assertEq(usd.balanceOf(payee), 4 * U);
        assertEq(vault.remainingToday(owner, agent), 96 * U);
        assertEq(vault.balanceOf(owner, agent), 96 * U);
    }

    function test_holdsLargePaymentThenOwnerApproves() public {
        vm.prank(agent);
        (uint256 id, Portio.Status s,) = vault.pay(owner, payee, 48 * U);
        assertEq(uint8(s), uint8(Portio.Status.Held));
        assertEq(usd.balanceOf(payee), 0);
        assertEq(vault.balanceOf(owner, agent), 52 * U); // reserved
        vm.prank(owner);
        vault.approveHeld(id);
        assertEq(usd.balanceOf(payee), 48 * U);
        assertEq(vault.remainingToday(owner, agent), 52 * U);
    }

    function test_ownerCanRejectHeldAndGetFundsBack() public {
        vm.prank(agent);
        (uint256 id,,) = vault.pay(owner, payee, 48 * U);
        vm.prank(owner);
        vault.rejectHeld(id);
        assertEq(vault.balanceOf(owner, agent), 100 * U);
        assertEq(usd.balanceOf(payee), 0);
    }

    function test_blocksUnknownPayeeWithoutReverting() public {
        vm.expectEmit(true, true, true, true);
        emit Decision(1, owner, agent, stranger, 90 * U, Portio.Status.Blocked, Portio.Reason.NotAllowlisted);
        vm.prank(agent);
        (, Portio.Status s, Portio.Reason r) = vault.pay(owner, stranger, 90 * U);
        assertEq(uint8(s), uint8(Portio.Status.Blocked));
        assertEq(uint8(r), uint8(Portio.Reason.NotAllowlisted));
        assertEq(usd.balanceOf(stranger), 0);
        assertEq(vault.balanceOf(owner, agent), 100 * U);
    }

    function test_dailyCapBlocksThenResetsNextDay() public {
        vm.startPrank(agent);
        for (uint256 i; i < 10; i++) vault.pay(owner, payee, 10 * U); // exactly the cap
        (, Portio.Status s, Portio.Reason r) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(s), uint8(Portio.Status.Blocked));
        assertEq(uint8(r), uint8(Portio.Reason.InsufficientBalance)); // balance is gone too
        vm.stopPrank();
        vm.prank(owner);
        vault.fund(agent, 50 * U);
        vm.prank(agent);
        (, s, r) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(s), uint8(Portio.Status.Blocked));
        assertEq(uint8(r), uint8(Portio.Reason.CapExceeded));
        vm.warp(block.timestamp + 1 days);
        vm.prank(agent);
        (, s,) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(s), uint8(Portio.Status.Approved));
    }

    function test_blocksAfterExpiry() public {
        vm.warp(block.timestamp + 21 days);
        vm.prank(agent);
        (, Portio.Status s, Portio.Reason r) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(s), uint8(Portio.Status.Blocked));
        assertEq(uint8(r), uint8(Portio.Reason.Expired));
    }

    function test_revokeAndRestore() public {
        vm.prank(owner);
        vault.revoke(agent);
        vm.prank(agent);
        (, , Portio.Reason r) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(r), uint8(Portio.Reason.Revoked));
        vm.prank(owner);
        vault.restore(agent);
        vm.prank(agent);
        (, Portio.Status s,) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(s), uint8(Portio.Status.Approved));
    }

    function test_revokeAllHaltsEveryAgent() public {
        vm.prank(owner);
        vault.revokeAll();
        vm.prank(agent);
        (, , Portio.Reason r) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(r), uint8(Portio.Reason.Revoked));
        vm.prank(owner);
        vault.restoreAll();
        vm.prank(agent);
        (, Portio.Status s,) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(s), uint8(Portio.Status.Approved));
    }

    function test_approveHeldRevertsAfterRevoke() public {
        vm.prank(agent);
        (uint256 id,,) = vault.pay(owner, payee, 48 * U);
        vm.startPrank(owner);
        vault.revoke(agent);
        vm.expectRevert(Portio.AgentRevoked.selector);
        vault.approveHeld(id);
        vault.rejectHeld(id); // owner can still release the funds
        vm.stopPrank();
        assertEq(vault.balanceOf(owner, agent), 100 * U);
    }

    function test_approveHeldRevertsIfPayeeRemoved() public {
        vm.prank(agent);
        (uint256 id,,) = vault.pay(owner, payee, 48 * U);
        vm.startPrank(owner);
        vault.setPayee(agent, payee, false);
        vm.expectRevert(Portio.PayeeRemoved.selector);
        vault.approveHeld(id);
        vault.rejectHeld(id); // funds can still be released
        vm.stopPrank();
        assertEq(vault.balanceOf(owner, agent), 100 * U);
        assertEq(usd.balanceOf(payee), 0);
    }

    function test_approveHeldRespectsDailyCap() public {
        vm.startPrank(agent);
        (uint256 id,,) = vault.pay(owner, payee, 48 * U); // held
        for (uint256 i; i < 5; i++) vault.pay(owner, payee, 10 * U); // 50 spent
        vm.stopPrank();
        vm.prank(owner);
        vault.approveHeld(id); // 50 + 48 = 98 <= 100
        vm.prank(agent);
        (, Portio.Status s, Portio.Reason r) = vault.pay(owner, payee, 5 * U);
        assertEq(uint8(s), uint8(Portio.Status.Blocked));
        assertEq(uint8(r), uint8(Portio.Reason.InsufficientBalance)); // 2 left in balance
        vm.prank(owner);
        vault.fund(agent, 50 * U);
        vm.prank(agent);
        (, s, r) = vault.pay(owner, payee, 5 * U); // 98 spent + 5 > 100
        assertEq(uint8(s), uint8(Portio.Status.Blocked));
        assertEq(uint8(r), uint8(Portio.Reason.CapExceeded));
    }

    function test_reentrantTokenCannotReenter() public {
        EvilToken evil = new EvilToken();
        Portio v = new Portio(address(evil));
        evil.setVault(v);
        evil.mint(owner, 100 * U);
        vm.startPrank(owner);
        evil.approve(address(v), type(uint256).max);
        v.setPolicy(agent, uint128(100 * U), uint128(50 * U), uint64(block.timestamp + 1 days));
        v.setPayee(agent, payee, true);
        v.fund(agent, 100 * U);
        vm.stopPrank();
        evil.arm(owner, agent, payee);
        vm.prank(agent);
        (, Portio.Status s,) = v.pay(owner, payee, 10 * U);
        assertEq(uint8(s), uint8(Portio.Status.Approved));
        assertTrue(evil.attempted());
        assertFalse(evil.reentered()); // nonReentrant stopped every re-entry
        assertEq(evil.balanceOf(payee), 10 * U);
        assertEq(v.balanceOf(owner, agent), 90 * U);
    }

    function test_agentCannotSpendSomeoneElsesAllowance() public {
        vm.prank(stranger);
        (, Portio.Status s, Portio.Reason r) = vault.pay(owner, payee, 1 * U);
        assertEq(uint8(s), uint8(Portio.Status.Blocked));
        assertEq(uint8(r), uint8(Portio.Reason.NoAllowance));
    }

    function test_onlyHeldOwnerCanDecide() public {
        vm.prank(agent);
        (uint256 id,,) = vault.pay(owner, payee, 48 * U);
        vm.prank(stranger);
        vm.expectRevert(Portio.NotHeldOwner.selector);
        vault.approveHeld(id);
        vm.prank(agent);
        vm.expectRevert(Portio.NotHeldOwner.selector);
        vault.rejectHeld(id);
    }

    function test_withdrawOnlyUnreserved() public {
        vm.prank(agent);
        vault.pay(owner, payee, 48 * U); // 48 now reserved
        vm.startPrank(owner);
        vm.expectRevert(Portio.InsufficientBalance.selector);
        vault.withdraw(agent, 60 * U);
        vault.withdraw(agent, 52 * U);
        vm.stopPrank();
        assertEq(usd.balanceOf(owner), 1_000 * U - 100 * U + 52 * U);
    }

    function test_zeroAmountBlocked() public {
        vm.prank(agent);
        (, , Portio.Reason r) = vault.pay(owner, payee, 0);
        assertEq(uint8(r), uint8(Portio.Reason.InvalidAmount));
    }

    function test_invalidPolicyReverts() public {
        vm.startPrank(owner);
        vm.expectRevert(Portio.InvalidPolicy.selector);
        vault.setPolicy(agent, 0, 1, uint64(block.timestamp + 1 days));
        vm.expectRevert(Portio.InvalidPolicy.selector);
        vault.setPolicy(agent, 1, 1, uint64(block.timestamp));
        vm.stopPrank();
    }

    /// Fuzz: whatever the agent tries, approved spend in a day never exceeds the cap,
    /// the payee receives exactly the approved amounts, and the vault always holds
    /// the unreserved balance plus held reserves.
    function testFuzz_capAndConservation(uint64[8] memory amts) public {
        uint256 paid;
        uint256 reserved;
        vm.startPrank(agent);
        for (uint256 i; i < amts.length; i++) {
            uint256 a = bound(amts[i], 1, 60 * U);
            (, Portio.Status s,) = vault.pay(owner, payee, a);
            if (s == Portio.Status.Approved) paid += a;
            if (s == Portio.Status.Held) reserved += a;
        }
        vm.stopPrank();
        assertLe(paid, 100 * U);
        assertEq(usd.balanceOf(payee), paid);
        assertEq(usd.balanceOf(address(vault)), vault.balanceOf(owner, agent) + reserved);
    }
}
