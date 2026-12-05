// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Portio
/// @notice On-chain spending allowances for AI agents. An owner funds an agent in a stablecoin
///         and sets limits; the contract approves, holds or blocks every payment the agent attempts.
///         Blocked payments do NOT revert, so the refusal is itself an on-chain event with a tx hash.
contract Portio {
    enum Status { Approved, Held, Blocked, Rejected }
    enum Reason { None, InvalidAmount, NoAllowance, Revoked, Expired, NotAllowlisted, InsufficientBalance, CapExceeded }

    struct Policy {
        uint128 dailyCap;     // max approved spend per UTC day
        uint128 approveAbove; // payments above this are held for the owner
        uint128 spentToday;
        uint64 expiry;        // agent authority ends after this timestamp
        uint32 day;           // UTC day index of spentToday
        bool revoked;
    }

    struct Held {
        address owner;
        address agent;
        address to;
        uint128 amount;
        bool open;
    }

    IERC20Min public immutable token;
    uint256 public nextId;

    mapping(address owner => bool) public allRevoked;
    mapping(address owner => mapping(address agent => Policy)) internal _policy;
    mapping(address owner => mapping(address agent => mapping(address payee => bool))) public isPayee;
    mapping(address owner => mapping(address agent => uint256)) public balanceOf; // unreserved funds
    mapping(uint256 id => Held) public held;

    uint256 private _lock = 1;

    event Decision(uint256 indexed id, address indexed owner, address indexed agent, address to, uint256 amount, Status status, Reason reason);
    event Funded(address indexed owner, address indexed agent, uint256 amount);
    event Withdrawn(address indexed owner, address indexed agent, uint256 amount);
    event PolicySet(address indexed owner, address indexed agent, uint128 dailyCap, uint128 approveAbove, uint64 expiry);
    event PayeeSet(address indexed owner, address indexed agent, address indexed payee, bool allowed);
    /// @dev agent == address(0) means every agent of the owner.
    event RevokedSet(address indexed owner, address indexed agent, bool revoked);

    error ZeroAddress();
    error InvalidPolicy();
    error InsufficientBalance();
    error HeldNotOpen();
    error NotHeldOwner();
    error AgentRevoked();
    error PayeeRemoved();
    error CapExceeded();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        token = IERC20Min(token_);
    }

    // ───────────────────────── owner: configure ─────────────────────────

    function setPolicy(address agent, uint128 dailyCap, uint128 approveAbove, uint64 expiry) external {
        if (agent == address(0)) revert ZeroAddress();
        if (dailyCap == 0 || expiry <= block.timestamp) revert InvalidPolicy();
        Policy storage p = _policy[msg.sender][agent];
        p.dailyCap = dailyCap;
        p.approveAbove = approveAbove;
        p.expiry = expiry;
        emit PolicySet(msg.sender, agent, dailyCap, approveAbove, expiry);
    }

    function setPayee(address agent, address payee, bool allowed) external {
        if (payee == address(0)) revert ZeroAddress();
        isPayee[msg.sender][agent][payee] = allowed;
        emit PayeeSet(msg.sender, agent, payee, allowed);
    }

    function fund(address agent, uint256 amount) external nonReentrant {
        if (agent == address(0)) revert ZeroAddress();
        balanceOf[msg.sender][agent] += amount;
        emit Funded(msg.sender, agent, amount);
        _pull(msg.sender, amount);
    }

    function withdraw(address agent, uint256 amount) external nonReentrant {
        if (amount > balanceOf[msg.sender][agent]) revert InsufficientBalance();
        balanceOf[msg.sender][agent] -= amount;
        emit Withdrawn(msg.sender, agent, amount);
        _send(msg.sender, amount);
    }

    function revoke(address agent) external {
        _policy[msg.sender][agent].revoked = true;
        emit RevokedSet(msg.sender, agent, true);
    }

    function restore(address agent) external {
        _policy[msg.sender][agent].revoked = false;
        emit RevokedSet(msg.sender, agent, false);
    }

    function revokeAll() external {
        allRevoked[msg.sender] = true;
        emit RevokedSet(msg.sender, address(0), true);
    }

    function restoreAll() external {
        allRevoked[msg.sender] = false;
        emit RevokedSet(msg.sender, address(0), false);
    }

    // ───────────────────────── agent: pay ─────────────────────────

    /// @notice Called by the agent. Never reverts on a policy violation: it emits a Blocked decision instead.
    function pay(address owner, address to, uint256 amount)
        external
        nonReentrant
        returns (uint256 id, Status status, Reason reason)
    {
        Policy storage p = _policy[owner][msg.sender];
        id = ++nextId;
        reason = _screen(owner, msg.sender, to, amount, p);
        if (reason != Reason.None) {
            emit Decision(id, owner, msg.sender, to, amount, Status.Blocked, reason);
            return (id, Status.Blocked, reason);
        }
        _roll(p);
        balanceOf[owner][msg.sender] -= amount;
        if (amount > p.approveAbove) {
            held[id] = Held(owner, msg.sender, to, uint128(amount), true);
            emit Decision(id, owner, msg.sender, to, amount, Status.Held, Reason.None);
            return (id, Status.Held, Reason.None);
        }
        p.spentToday += uint128(amount);
        emit Decision(id, owner, msg.sender, to, amount, Status.Approved, Reason.None);
        _send(to, amount);
        return (id, Status.Approved, Reason.None);
    }

    // ───────────────────────── owner: decide held payments ─────────────────────────

    function approveHeld(uint256 id) external nonReentrant {
        Held storage h = held[id];
        if (!h.open) revert HeldNotOpen();
        if (h.owner != msg.sender) revert NotHeldOwner();
        Policy storage p = _policy[msg.sender][h.agent];
        if (allRevoked[msg.sender] || p.revoked) revert AgentRevoked();
        if (!isPayee[msg.sender][h.agent][h.to]) revert PayeeRemoved();
        _roll(p);
        if (uint256(p.spentToday) + h.amount > p.dailyCap) revert CapExceeded();
        h.open = false;
        p.spentToday += h.amount;
        emit Decision(id, msg.sender, h.agent, h.to, h.amount, Status.Approved, Reason.None);
        _send(h.to, h.amount);
    }

    function rejectHeld(uint256 id) external {
        Held storage h = held[id];
        if (!h.open) revert HeldNotOpen();
        if (h.owner != msg.sender) revert NotHeldOwner();
        h.open = false;
        balanceOf[msg.sender][h.agent] += h.amount;
        emit Decision(id, msg.sender, h.agent, h.to, h.amount, Status.Rejected, Reason.None);
    }

    // ───────────────────────── views ─────────────────────────

    function policyOf(address owner, address agent) external view returns (Policy memory) {
        return _policy[owner][agent];
    }

    function remainingToday(address owner, address agent) external view returns (uint256) {
        Policy storage p = _policy[owner][agent];
        uint256 spent = _spent(p);
        return spent >= p.dailyCap ? 0 : p.dailyCap - spent;
    }

    // ───────────────────────── internals ─────────────────────────

    function _screen(address owner, address agent, address to, uint256 amount, Policy storage p)
        private
        view
        returns (Reason)
    {
        if (amount == 0) return Reason.InvalidAmount;
        if (p.expiry == 0) return Reason.NoAllowance;
        if (allRevoked[owner] || p.revoked) return Reason.Revoked;
        if (block.timestamp > p.expiry) return Reason.Expired;
        if (!isPayee[owner][agent][to]) return Reason.NotAllowlisted;
        if (amount > balanceOf[owner][agent]) return Reason.InsufficientBalance;
        if (_spent(p) + amount > p.dailyCap) return Reason.CapExceeded;
        return Reason.None;
    }

    function _spent(Policy storage p) private view returns (uint256) {
        return p.day == uint32(block.timestamp / 1 days) ? p.spentToday : 0;
    }

    function _roll(Policy storage p) private {
        uint32 d = uint32(block.timestamp / 1 days);
        if (p.day != d) {
            p.day = d;
            p.spentToday = 0;
        }
    }

    function _pull(address from, uint256 amount) private {
        (bool ok, bytes memory r) = address(token).call(abi.encodeCall(IERC20Min.transferFrom, (from, address(this), amount)));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }

    function _send(address to, uint256 amount) private {
        (bool ok, bytes memory r) = address(token).call(abi.encodeCall(IERC20Min.transfer, (to, amount)));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }
}
