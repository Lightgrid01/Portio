import {
  BaseError,
  ContractFunctionRevertedError,
  formatUnits,
  getAbiItem,
  parseAbi,
  parseEventLogs,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { getLogsChunked, MAX_LOG_RANGE, TUSD8_DECIMALS } from "@aevum-kit/aevum";
import { portioAbi } from "./abi";
import {
  ERROR_TEXT,
  REASON_NAMES,
  STATUS_NAMES,
  type Decision,
  type DecisionFilter,
  type HeldPayment,
  type PayeeEvent,
  type PolicyEvent,
  type PortioScan,
  type RevokeEvent,
  type PayResult,
  type Policy,
  type TxResult,
} from "./types";

const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
]);

const decisionEvent = getAbiItem({ abi: portioAbi, name: "Decision" });
const portioEvents = portioAbi.filter((item) => item.type === "event");

type WriteName =
  | "setPolicy"
  | "setPayee"
  | "fund"
  | "withdraw"
  | "revoke"
  | "restore"
  | "revokeAll"
  | "restoreAll"
  | "approveHeld"
  | "rejectHeld"
  | "pay";

/** Parse a human amount such as "1.5" into tUSD8 base units. */
export const parseTusd = (amount: string): bigint => parseUnits(amount, TUSD8_DECIMALS);
/** Format tUSD8 base units as a human amount such as "1.5". */
export const formatTusd = (amount: bigint): string => formatUnits(amount, TUSD8_DECIMALS);

/** A contract revert or RPC failure, with a readable message and the custom error name when there is one. */
export class PortioError extends Error {
  constructor(
    readonly errorName: string | undefined,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "PortioError";
  }
}

/** Turn anything thrown by viem into a PortioError. */
export function decodeError(error: unknown): PortioError {
  if (error instanceof PortioError) return error;
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const name = reverted.data?.errorName;
      return new PortioError(name, (name && ERROR_TEXT[name]) || reverted.shortMessage, { cause: error });
    }
    return new PortioError(undefined, error.shortMessage, { cause: error });
  }
  return new PortioError(undefined, error instanceof Error ? error.message : String(error), { cause: error });
}

export interface PortioConfig {
  /** The deployed Portio contract. */
  address: Address;
  publicClient: PublicClient;
  /** Needed for anything that sends a transaction. Its account is the owner or the agent. */
  walletClient?: WalletClient;
  /** Block the contract was deployed at. Event scans start here by default. */
  deployBlock?: bigint;
  /** Aevum’s own faucet and scripts use legacy (type 0) transactions, which are the safest choice there. */
  txType?: "legacy" | "eip1559";
}

export interface WatchOptions extends DecisionFilter {
  /** Poll interval in milliseconds. Aevum has no WebSocket RPC, so this polls over HTTPS. */
  pollMs?: number;
  /** First block to report. Defaults to the next block. */
  fromBlock?: bigint;
  onError?: (error: PortioError) => void;
}

interface RawLog {
  eventName: string;
  args: RawDecisionLog["args"] & {
    dailyCap?: bigint;
    approveAbove?: bigint;
    expiry?: bigint;
    payee?: Address;
    allowed?: boolean;
    revoked?: boolean;
  };
  transactionHash: Hex | null;
  blockNumber: bigint | null;
  logIndex: number | null;
}

interface RawDecisionLog {
  args: {
    id?: bigint;
    owner?: Address;
    agent?: Address;
    to?: Address;
    amount?: bigint;
    status?: number;
    reason?: number;
  };
  transactionHash: Hex | null;
  blockNumber: bigint | null;
  logIndex: number | null;
}

function toDecision(log: RawDecisionLog): Decision {
  const { id, owner, agent, to, amount, status, reason } = log.args;
  if (
    id === undefined || owner === undefined || agent === undefined || to === undefined ||
    amount === undefined || status === undefined || reason === undefined ||
    log.transactionHash === null || log.blockNumber === null || log.logIndex === null
  ) {
    throw new PortioError(undefined, "Received an incomplete Decision log");
  }
  const statusName = STATUS_NAMES[status];
  const reasonName = REASON_NAMES[reason];
  if (statusName === undefined || reasonName === undefined) {
    throw new PortioError(undefined, `Unknown decision code (status ${status}, reason ${reason})`);
  }
  return {
    id, owner, agent, to, amount,
    status: statusName,
    reason: reasonName,
    txHash: log.transactionHash,
    blockNumber: log.blockNumber,
    logIndex: log.logIndex,
  };
}

const byChainOrder = (a: Decision, b: Decision): number =>
  a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : a.logIndex - b.logIndex;

/**
 * Approving or rejecting a held payment emits a second Decision with the same id.
 * This keeps the latest event per id, which is the payment’s current state, oldest payment first.
 */
export function latestPerId(decisions: readonly Decision[]): Decision[] {
  const latest = new Map<bigint, Decision>();
  for (const d of [...decisions].sort(byChainOrder)) latest.set(d.id, d);
  return [...latest.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const sameAddress = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase();

export class Portio {
  readonly address: Address;
  readonly publicClient: PublicClient;
  readonly walletClient: WalletClient | undefined;
  readonly deployBlock: bigint;
  private readonly txType: "legacy" | "eip1559";

  constructor(config: PortioConfig) {
    this.address = config.address;
    this.publicClient = config.publicClient;
    this.walletClient = config.walletClient;
    this.deployBlock = config.deployBlock ?? 0n;
    this.txType = config.txType ?? "legacy";
  }

  // ---------- reads ----------

  token(): Promise<Address> {
    return this.publicClient.readContract({ address: this.address, abi: portioAbi, functionName: "token" });
  }

  async policyOf(owner: Address, agent: Address): Promise<Policy> {
    const p = await this.publicClient.readContract({
      address: this.address, abi: portioAbi, functionName: "policyOf", args: [owner, agent],
    });
    return {
      dailyCap: p.dailyCap,
      approveAbove: p.approveAbove,
      spentToday: p.spentToday,
      expiry: p.expiry,
      day: p.day,
      revoked: p.revoked,
    };
  }

  /** Funded balance the agent can still use, not counting payments held for approval. */
  balanceOf(owner: Address, agent: Address): Promise<bigint> {
    return this.publicClient.readContract({
      address: this.address, abi: portioAbi, functionName: "balanceOf", args: [owner, agent],
    });
  }

  /** What the agent may still spend today, accounting for the UTC day rolling over. */
  remainingToday(owner: Address, agent: Address): Promise<bigint> {
    return this.publicClient.readContract({
      address: this.address, abi: portioAbi, functionName: "remainingToday", args: [owner, agent],
    });
  }

  isPayee(owner: Address, agent: Address, payee: Address): Promise<boolean> {
    return this.publicClient.readContract({
      address: this.address, abi: portioAbi, functionName: "isPayee", args: [owner, agent, payee],
    });
  }

  allRevoked(owner: Address): Promise<boolean> {
    return this.publicClient.readContract({
      address: this.address, abi: portioAbi, functionName: "allRevoked", args: [owner],
    });
  }

  async held(id: bigint): Promise<HeldPayment> {
    const [owner, agent, to, amount, open] = await this.publicClient.readContract({
      address: this.address, abi: portioAbi, functionName: "held", args: [id],
    });
    return { id, owner, agent, to, amount, open };
  }

  /** Highest decision id issued so far (0 when nothing has happened). */
  nextId(): Promise<bigint> {
    return this.publicClient.readContract({ address: this.address, abi: portioAbi, functionName: "nextId" });
  }

  // ---------- owner actions ----------

  setPolicy(agent: Address, dailyCap: bigint, approveAbove: bigint, expiry: bigint): Promise<TxResult> {
    return this.send("setPolicy", [agent, dailyCap, approveAbove, expiry]);
  }

  setPayee(agent: Address, payee: Address, allowed: boolean): Promise<TxResult> {
    return this.send("setPayee", [agent, payee, allowed]);
  }

  /** Approve the token for Portio when needed, then fund the agent. Returns the funding transaction. */
  async fund(agent: Address, amount: bigint): Promise<TxResult> {
    const wallet = this.requireWallet();
    const owner = this.requireAccount(wallet);
    const token = await this.token();
    const allowance = await this.publicClient.readContract({
      address: token, abi: erc20Abi, functionName: "allowance", args: [owner, this.address],
    });
    if (allowance < amount) {
      try {
        const hash = await wallet.writeContract({
          address: token, abi: erc20Abi, functionName: "approve", args: [this.address, amount],
          account: wallet.account ?? null, chain: wallet.chain ?? null, type: this.txType,
        } as never);
        await this.confirm(hash);
      } catch (e) {
        throw decodeError(e);
      }
    }
    return this.send("fund", [agent, amount]);
  }

  withdraw(agent: Address, amount: bigint): Promise<TxResult> {
    return this.send("withdraw", [agent, amount]);
  }

  revoke(agent: Address): Promise<TxResult> {
    return this.send("revoke", [agent]);
  }

  restore(agent: Address): Promise<TxResult> {
    return this.send("restore", [agent]);
  }

  /** Stop every agent this owner funds, in one transaction. */
  revokeAll(): Promise<TxResult> {
    return this.send("revokeAll", []);
  }

  restoreAll(): Promise<TxResult> {
    return this.send("restoreAll", []);
  }

  approveHeld(id: bigint): Promise<TxResult> {
    return this.send("approveHeld", [id]);
  }

  rejectHeld(id: bigint): Promise<TxResult> {
    return this.send("rejectHeld", [id]);
  }

  // ---------- agent action ----------

  /**
   * Attempt a payment as the agent. A blocked payment does not revert: it is a successful transaction
   * whose Decision event says Blocked, so the refusal has a transaction hash.
   */
  async pay(owner: Address, to: Address, amount: bigint): Promise<PayResult> {
    const tx = await this.send("pay", [owner, to, amount]);
    const decision = this.decisionsFromReceipt(tx.receipt)[0];
    if (!decision) throw new PortioError(undefined, "The transaction succeeded but emitted no Decision event");
    return { ...tx, decision };
  }

  // ---------- events ----------

  /**
   * Decision events in a block range, in chain order. A held payment appears twice: once when held and once when decided
   * (see `latestPerId`). Aevum limits eth_getLogs to 1,000 blocks per call,
   * so this reads in chunks. Starts at the deploy block unless `fromBlock` is given.
   */
  async getDecisions(
    filter: DecisionFilter & {
      fromBlock?: bigint;
      toBlock?: bigint;
      onProgress?: (done: bigint, total: bigint) => void;
    } = {},
  ): Promise<Decision[]> {
    const args: Record<string, unknown> = {};
    if (filter.owner) args.owner = filter.owner;
    if (filter.agent) args.agent = filter.agent;
    // viem caches getBlockNumber for a few seconds by default; ask for the live head so recent decisions aren’t missed.
    const toBlock = filter.toBlock ?? (await this.publicClient.getBlockNumber({ cacheTime: 0 }));
    const logs = await getLogsChunked(this.publicClient, {
      address: this.address,
      event: decisionEvent,
      args,
      fromBlock: filter.fromBlock ?? this.deployBlock,
      toBlock,
      ...(filter.onProgress ? { onProgress: filter.onProgress } : {}),
    });
    return (logs as unknown as RawDecisionLog[])
      .map(toDecision)
      .sort(byChainOrder);
  }

  /** Poll for new decisions. Returns a function that stops watching. */
  watchDecisions(onDecisions: (decisions: Decision[]) => void, options: WatchOptions = {}): () => void {
    const pollMs = options.pollMs ?? 4000;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor = options.fromBlock;

    const tick = async (): Promise<void> => {
      if (stopped) return;
      try {
        const head = await this.publicClient.getBlockNumber({ cacheTime: 0 });
        cursor ??= head + 1n;
        if (head >= cursor) {
          const found = await this.getDecisions({
            ...(options.owner ? { owner: options.owner } : {}),
            ...(options.agent ? { agent: options.agent } : {}),
            fromBlock: cursor,
            toBlock: head,
          });
          cursor = head + 1n;
          if (found.length > 0 && !stopped) onDecisions(found);
        }
      } catch (e) {
        options.onError?.(decodeError(e));
      }
      if (!stopped) timer = setTimeout(() => void tick(), pollMs);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }

  /**
   * Every Portio event (decisions, policies, payees, revokes) in a block range, in one pass.
   * Reads in ≤1,000-block chunks, a few at a time. Use it to build a dashboard: agents come from `policies`,
   * allowed payees from `payees`, the activity feed from `decisions`. Defaults to deploy block → latest.
   */
  async scanEvents(
    options: {
      fromBlock?: bigint;
      toBlock?: bigint;
      /** Chunks fetched at the same time. Keep it small: the public RPC is shared. */
      concurrency?: number;
      onProgress?: (done: number, total: number) => void;
    } = {},
  ): Promise<PortioScan> {
    const fromBlock = options.fromBlock ?? this.deployBlock;
    const toBlock = options.toBlock ?? (await this.publicClient.getBlockNumber({ cacheTime: 0 }));
    const empty: PortioScan = { fromBlock, toBlock, decisions: [], policies: [], payees: [], revokes: [] };
    if (toBlock < fromBlock) return empty;

    const ranges: Array<[bigint, bigint]> = [];
    for (let start = fromBlock; start <= toBlock; start += MAX_LOG_RANGE) {
      const end = start + MAX_LOG_RANGE - 1n;
      ranges.push([start, end > toBlock ? toBlock : end]);
    }

    const results: RawLog[][] = new Array<RawLog[]>(ranges.length);
    let next = 0;
    let done = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < ranges.length; i = next++) {
        const range = ranges[i];
        if (!range) continue;
        // viem types `events` as a fixed tuple; the filtered ABI is a runtime list, so the shape is asserted here.
        const logs = await this.publicClient.getLogs({
          address: this.address,
          events: portioEvents,
          fromBlock: range[0],
          toBlock: range[1],
        } as never);
        results[i] = logs as unknown as RawLog[];
        options.onProgress?.(++done, ranges.length);
      }
    };
    const workers = Math.max(1, Math.min(options.concurrency ?? 3, ranges.length));
    await Promise.all(Array.from({ length: workers }, worker));

    const scan: PortioScan = { ...empty };
    for (const log of results.flat()) {
      const meta = { txHash: log.transactionHash, blockNumber: log.blockNumber, logIndex: log.logIndex };
      if (meta.txHash === null || meta.blockNumber === null || meta.logIndex === null) continue;
      const m = { txHash: meta.txHash, blockNumber: meta.blockNumber, logIndex: meta.logIndex };
      const a = log.args;
      switch (log.eventName) {
        case "Decision":
          scan.decisions.push(toDecision(log));
          break;
        case "PolicySet":
          scan.policies.push({ ...m, owner: a.owner!, agent: a.agent!, dailyCap: a.dailyCap!, approveAbove: a.approveAbove!, expiry: a.expiry! } satisfies PolicyEvent);
          break;
        case "PayeeSet":
          scan.payees.push({ ...m, owner: a.owner!, agent: a.agent!, payee: a.payee!, allowed: a.allowed! } satisfies PayeeEvent);
          break;
        case "RevokedSet":
          scan.revokes.push({ ...m, owner: a.owner!, agent: a.agent!, revoked: a.revoked! } satisfies RevokeEvent);
          break;
        default:
          break; // Funded and Withdrawn are not needed for the dashboard
      }
    }
    scan.decisions.sort(byChainOrder);
    return scan;
  }

  /** Decisions emitted by this contract inside one transaction receipt. */
  decisionsFromReceipt(receipt: TransactionReceipt): Decision[] {
    const logs = parseEventLogs({ abi: portioAbi, eventName: "Decision", logs: receipt.logs });
    return logs.filter((l) => sameAddress(l.address, this.address)).map((l) => toDecision(l as RawDecisionLog));
  }

  // ---------- internals ----------

  private requireWallet(): WalletClient {
    if (!this.walletClient) throw new PortioError(undefined, "This action needs a walletClient");
    return this.walletClient;
  }

  private requireAccount(wallet: WalletClient): Address {
    const account = wallet.account;
    if (!account) throw new PortioError(undefined, "The walletClient has no account");
    return account.address;
  }

  private async confirm(hash: Hex): Promise<TransactionReceipt> {
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new PortioError(undefined, `Transaction ${hash} reverted`);
    return receipt;
  }

  /** Simulate first so reverts surface as readable errors, then send and wait. */
  private async send(functionName: WriteName, args: readonly unknown[]): Promise<TxResult> {
    const wallet = this.requireWallet();
    this.requireAccount(wallet);
    try {
      // viem’s overloads can’t express a function name chosen at runtime, so the call shape is asserted once here.
      const { request } = await this.publicClient.simulateContract({
        address: this.address,
        abi: portioAbi,
        functionName,
        args,
        account: wallet.account,
      } as never);
      const hash = await wallet.writeContract({ ...(request as object), type: this.txType } as never);
      const receipt = await this.confirm(hash);
      return { hash, receipt };
    } catch (e) {
      throw decodeError(e);
    }
  }
}

/** Create a Portio client. */
export const createPortio = (config: PortioConfig): Portio => new Portio(config);
