import type { Address, Hex, TransactionReceipt } from "viem";

/** Mirrors `enum Status` in Portio.sol. The numeric order must match the contract. */
export const STATUS_NAMES = ["Approved", "Held", "Blocked", "Rejected"] as const;
export type StatusName = (typeof STATUS_NAMES)[number];

/** Mirrors `enum Reason` in Portio.sol. The numeric order must match the contract. */
export const REASON_NAMES = [
  "None",
  "InvalidAmount",
  "NoAllowance",
  "Revoked",
  "Expired",
  "NotAllowlisted",
  "InsufficientBalance",
  "CapExceeded",
] as const;
export type ReasonName = (typeof REASON_NAMES)[number];

/** Plain-language explanation of each block reason, for UIs and logs. */
export const REASON_TEXT: Record<ReasonName, string> = {
  None: "Within limits",
  InvalidAmount: "Amount must be above zero",
  NoAllowance: "No allowance has been set for this agent",
  Revoked: "Access is switched off",
  Expired: "The agent’s access has ended",
  NotAllowlisted: "Payee isn’t on the allowed list",
  InsufficientBalance: "Not enough funded for this payment",
  CapExceeded: "Daily cap reached",
};

/** Plain-language text for the contract’s custom errors (what reverts, as opposed to what is blocked). */
export const ERROR_TEXT: Record<string, string> = {
  AgentRevoked: "This agent’s access is switched off",
  CapExceeded: "Approving this would pass the daily cap",
  HeldNotOpen: "That held payment has already been decided",
  InsufficientBalance: "Not enough funded",
  InvalidPolicy: "Invalid limits: the daily cap must be above zero and the access end must be in the future",
  NotHeldOwner: "Only the owner who funded this payment can decide it",
  PayeeRemoved: "That payee has been removed from the allowed list",
  Reentrancy: "Blocked a re-entrant call",
  TransferFailed: "The token transfer failed",
  ZeroAddress: "An address was empty",
};

/** An agent’s limits, as stored on-chain. Amounts are in token base units (tUSD8 has 6 decimals). */
export interface Policy {
  dailyCap: bigint;
  approveAbove: bigint;
  /** Spent in the window stored at `day`. Use `remainingToday` for a value that accounts for a new UTC day. */
  spentToday: bigint;
  /** Unix seconds. The agent can’t pay after this. */
  expiry: bigint;
  day: number;
  revoked: boolean;
}

/** One decision the contract made about a payment attempt (approved, held or blocked). */
export interface Decision {
  id: bigint;
  owner: Address;
  agent: Address;
  to: Address;
  amount: bigint;
  status: StatusName;
  reason: ReasonName;
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
}

/** A payment waiting for its owner’s approval. */
export interface HeldPayment {
  id: bigint;
  owner: Address;
  agent: Address;
  to: Address;
  amount: bigint;
  open: boolean;
}

export interface TxResult {
  hash: Hex;
  receipt: TransactionReceipt;
}

export interface PayResult extends TxResult {
  /** The decision the contract emitted for this payment. */
  decision: Decision;
}

export interface DecisionFilter {
  owner?: Address;
  agent?: Address;
}

interface EventMeta {
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
}

/** A `PolicySet` event: the owner set or changed an agent’s limits. */
export interface PolicyEvent extends EventMeta {
  owner: Address;
  agent: Address;
  dailyCap: bigint;
  approveAbove: bigint;
  expiry: bigint;
}

/** A `PayeeSet` event: the owner allowed or removed a payee for an agent. */
export interface PayeeEvent extends EventMeta {
  owner: Address;
  agent: Address;
  payee: Address;
  allowed: boolean;
}

/** A `RevokedSet` event. `agent` is the zero address when the owner revoked or restored every agent. */
export interface RevokeEvent extends EventMeta {
  owner: Address;
  agent: Address;
  revoked: boolean;
}

/** Everything Portio emitted in a block range. */
export interface PortioScan {
  fromBlock: bigint;
  toBlock: bigint;
  decisions: Decision[];
  policies: PolicyEvent[];
  payees: PayeeEvent[];
  revokes: RevokeEvent[];
}
