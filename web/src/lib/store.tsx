"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPublicClient, http, type Address } from "viem";
import {
  createPortio,
  deriveAgents,
  deriveAllRevoked,
  derivePayees,
  latestPerId,
  type Decision,
  type Policy,
  type PortioScan,
  type TxResult,
  type Portio,
} from "@portio/sdk";
import { batchMulticall, chain, deployBlock, demoOwner, explorerTx, knownNames, portioAddress } from "./config";
import { useWallet } from "./wallet";
import snapshotJson from "./snapshot.json";

export type AgentStatus = "active" | "paused" | "expired";

export interface PayeeView {
  address: Address;
  name: string;
  allowed: boolean;
}

export interface AgentView {
  address: Address;
  name: string;
  policy: Policy;
  /** Funded and still free to spend (not counting payments held for approval). */
  balance: bigint;
  remaining: bigint;
  /** Total of payments waiting for the owner. */
  held: bigint;
  payees: PayeeView[];
  status: AgentStatus;
}

export interface Notice {
  id: number;
  kind: "ok" | "error";
  message: string;
  href?: string;
}

interface StoreState {
  owner: Address | undefined;
  /** True when the connected wallet is the owner being shown, so actions are available. */
  canAct: boolean;
  watching: boolean;
  /** The wallet address someone pasted to watch, when there is one. */
  watchOwner: Address | undefined;
  setWatchOwner(address: Address | undefined): void;
  agents: AgentView[];
  selected: AgentView | undefined;
  selectAgent(address: Address): void;
  /** One entry per payment attempt, newest first, showing its current state. */
  payments: Decision[];
  blockTimes: ReadonlyMap<bigint, number>;
  allStopped: boolean;
  loading: boolean;
  /** How far the first read of the contract's history has got, while it is running. */
  progress: { done: number; total: number } | undefined;
  syncing: boolean;
  error: string | undefined;
  lastSyncedAt: number | undefined;
  pending: string | undefined;
  notice: Notice | undefined;
  act(label: string, run: (portio: Portio) => Promise<TxResult>): Promise<boolean>;
  rename(address: Address, name: string): void;
  nameOf(address: Address): string;
  refresh(): Promise<void>;
}

const StoreContext = createContext<StoreState | null>(null);
const same = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase();
const POLL_MS = 5000;
const TIME_LOOKUPS = 14;

export const publicClient = createPublicClient({ chain, transport: http(), ...(batchMulticall ? { batch: { multicall: true } } : {}) });
export const reader = createPortio({ address: portioAddress, publicClient, deployBlock });

// ---- small localStorage helpers: storage can be missing or full, and the app must still work ----

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
};

const bigintReplacer = (_key: string, value: unknown): unknown =>
  typeof value === "bigint" ? { __bigint: value.toString() } : value;
const bigintReviver = (_key: string, value: unknown): unknown => {
  if (value && typeof value === "object" && "__bigint" in value) return BigInt((value as { __bigint: string }).__bigint);
  return value;
};

const SCAN_KEY = `portio:scan:v1:${portioAddress.toLowerCase()}`;
const NAMES_KEY = "portio:names:v1";
const WATCH_KEY = "portio:watch:v1";

function loadScan(): PortioScan | null {
  const raw = read(SCAN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw, bigintReviver) as PortioScan;
    return typeof parsed.toBlock === "bigint" && Array.isArray(parsed.decisions) ? parsed : null;
  } catch {
    return null;
  }
}

/** The history saved at build time (see scripts/snapshot.ts). Ignored when empty or for another contract. */
function loadSnapshot(): PortioScan | null {
  try {
    const s = JSON.parse(JSON.stringify(snapshotJson), bigintReviver) as Partial<PortioScan> & { address?: string };
    if (typeof s.toBlock !== "bigint" || !Array.isArray(s.decisions)) return null;
    if (s.address?.toLowerCase() !== portioAddress.toLowerCase()) return null;
    return s as PortioScan;
  } catch {
    return null;
  }
}

const mergeScans = (base: PortioScan | null, next: PortioScan): PortioScan =>
  base === null
    ? next
    : {
        fromBlock: base.fromBlock,
        toBlock: next.toBlock,
        decisions: [...base.decisions, ...next.decisions],
        policies: [...base.policies, ...next.policies],
        payees: [...base.payees, ...next.payees],
        revokes: [...base.revokes, ...next.revokes],
      };

export function StoreProvider({ children }: { children: ReactNode }) {
  const wallet = useWallet();
  const [scan, setScan] = useState<PortioScan | null>(null);
  const [watchOwner, setWatchOwnerState] = useState<Address | undefined>();
  const [names, setNames] = useState<Record<string, string>>({});
  const [selectedAddress, setSelectedAddress] = useState<Address | undefined>();
  const [agentStates, setAgentStates] = useState<Map<string, { policy: Policy; balance: bigint; remaining: bigint }>>(new Map());
  const [allRevoked, setAllRevoked] = useState(false);
  const [blockTimes, setBlockTimes] = useState<ReadonlyMap<bigint, number>>(new Map());
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<{ done: number; total: number } | undefined>();
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [lastSyncedAt, setLastSyncedAt] = useState<number | undefined>();
  const [pending, setPending] = useState<string | undefined>();
  const [notice, setNotice] = useState<Notice | undefined>();

  const scanRef = useRef<PortioScan | null>(null);
  const busy = useRef(false);
  const noticeId = useRef(0);
  const timeCache = useRef(new Map<bigint, number>());

  const owner: Address | undefined = wallet.account ?? watchOwner ?? demoOwner;
  const canAct = wallet.account !== undefined && owner !== undefined && same(wallet.account, owner);

  // Restore saved state once, on the client.
  useEffect(() => {
    // Start from whichever saved history reaches furthest: this browser's cache or the snapshot shipped with the app.
    const cached = loadScan();
    const snapshot = loadSnapshot();
    const best = cached && snapshot ? (cached.toBlock >= snapshot.toBlock ? cached : snapshot) : (cached ?? snapshot);
    if (best) {
      scanRef.current = best;
      setScan(best);
      setLoading(false);
    }
    try {
      setNames(JSON.parse(read(NAMES_KEY) ?? "{}") as Record<string, string>);
    } catch {
      setNames({});
    }
    const watched = read(WATCH_KEY);
    if (watched && /^0x[0-9a-fA-F]{40}$/.test(watched)) setWatchOwnerState(watched as Address);
  }, []);

  const notify = useCallback((kind: Notice["kind"], message: string, href?: string) => {
    noticeId.current += 1;
    setNotice({ id: noticeId.current, kind, message, ...(href ? { href } : {}) });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), notice.kind === "error" ? 6000 : 3800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const loadBlockTimes = useCallback(async (decisions: Decision[]): Promise<void> => {
    const wanted = [...new Set(decisions.slice(-TIME_LOOKUPS).map((d) => d.blockNumber))].filter((b) => !timeCache.current.has(b));
    if (wanted.length === 0) return;
    await Promise.all(
      wanted.map(async (blockNumber) => {
        try {
          const block = await publicClient.getBlock({ blockNumber });
          timeCache.current.set(blockNumber, Number(block.timestamp) * 1000);
        } catch {
          /* a missing time just hides the "x min ago" label */
        }
      }),
    );
    setBlockTimes(new Map(timeCache.current));
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setSyncing(true);
    try {
      const head = await publicClient.getBlockNumber({ cacheTime: 0 });
      const from = (scanRef.current?.toBlock ?? deployBlock - 1n) + 1n;
      if (head >= from) {
        const next = await reader.scanEvents({
          fromBlock: from,
          toBlock: head,
          concurrency: 4,
          onProgress: (done, total) => setProgress({ done, total }),
        });
        const merged = mergeScans(scanRef.current, next);
        scanRef.current = merged;
        setScan(merged);
        write(SCAN_KEY, JSON.stringify(merged, bigintReplacer));
      }
      setError(undefined);
      setLastSyncedAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t reach the Aevum RPC");
    } finally {
      busy.current = false;
      setSyncing(false);
      setProgress(undefined);
      setLoading(false);
    }
  }, []);

  // Poll for new events, pausing while the tab is hidden.
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const agentAddresses = useMemo(() => (scan && owner ? deriveAgents(scan.policies, owner) : []), [scan, owner]);

  // Read each agent's live on-chain state whenever new events arrive.
  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    void (async () => {
      try {
        const [stopped, entries] = await Promise.all([
          reader.allRevoked(owner),
          Promise.all(
            agentAddresses.map(async (agent) => {
              const [policy, balance, remaining] = await Promise.all([
                reader.policyOf(owner, agent),
                reader.balanceOf(owner, agent),
                reader.remainingToday(owner, agent),
              ]);
              return [agent.toLowerCase(), { policy, balance, remaining }] as const;
            }),
          ),
        ]);
        if (cancelled) return;
        setAllRevoked(stopped);
        setAgentStates(new Map(entries));
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn’t read agent state");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [owner, agentAddresses, scan]);

  const payments = useMemo(() => {
    if (!scan || !owner) return [];
    const mine = scan.decisions.filter((d) => same(d.owner, owner));
    return latestPerId(mine).reverse();
  }, [scan, owner]);

  useEffect(() => {
    void loadBlockTimes([...payments].reverse());
  }, [payments, loadBlockTimes]);

  const nameOf = useCallback(
    (address: Address): string => names[address.toLowerCase()] ?? knownNames[address.toLowerCase()] ?? `${address.slice(0, 6)}…${address.slice(-4)}`,
    [names],
  );

  const agents = useMemo<AgentView[]>(() => {
    if (!scan || !owner) return [];
    const allowedNow = Date.now() / 1000;
    return agentAddresses.flatMap((address) => {
      const state = agentStates.get(address.toLowerCase());
      if (!state) return [];
      const held = payments
        .filter((p) => same(p.agent, address) && p.status === "Held")
        .reduce((sum, p) => sum + p.amount, 0n);
      const paused = allRevoked || state.policy.revoked;
      const expired = Number(state.policy.expiry) <= allowedNow;
      const status: AgentStatus = paused ? "paused" : expired ? "expired" : "active";
      const payees = derivePayees(scan.payees, owner, address).map((p) => ({
        address: p.payee,
        name: nameOf(p.payee),
        allowed: p.allowed,
      }));
      return [{ address, name: nameOf(address), ...state, held, payees, status }];
    });
  }, [scan, owner, agentAddresses, agentStates, allRevoked, payments, nameOf]);

  const selected = useMemo(
    () => agents.find((a) => selectedAddress && same(a.address, selectedAddress)) ?? agents[0],
    [agents, selectedAddress],
  );

  const allStopped = useMemo(() => (scan && owner ? deriveAllRevoked(scan.revokes, owner) : false) || allRevoked, [scan, owner, allRevoked]);

  const act = useCallback(
    async (label: string, run: (portio: Portio) => Promise<TxResult>): Promise<boolean> => {
      if (!wallet.account || !wallet.walletClient) {
        notify("error", "Connect your wallet first");
        return false;
      }
      setPending(label);
      try {
        if (!wallet.ready) await wallet.switchNetwork();
        const portio = createPortio({ address: portioAddress, publicClient, walletClient: wallet.walletClient, deployBlock });
        const result = await run(portio);
        notify("ok", `${label}: done`, explorerTx(result.hash));
        busy.current = false;
        await refresh();
        return true;
      } catch (e) {
        notify("error", e instanceof Error ? e.message : `${label} failed`);
        return false;
      } finally {
        setPending(undefined);
      }
    },
    [wallet, notify, refresh],
  );

  const setWatchOwner = useCallback((address: Address | undefined) => {
    setWatchOwnerState(address);
    write(WATCH_KEY, address ?? "");
  }, []);

  const rename = useCallback((address: Address, name: string) => {
    setNames((current) => {
      const next = { ...current };
      const trimmed = name.trim();
      if (trimmed) next[address.toLowerCase()] = trimmed;
      else delete next[address.toLowerCase()];
      write(NAMES_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const value: StoreState = {
    owner,
    canAct,
    watching: owner !== undefined && !canAct,
    watchOwner,
    setWatchOwner,
    agents,
    selected,
    selectAgent: setSelectedAddress,
    payments,
    blockTimes,
    allStopped,
    loading,
    progress,
    syncing,
    error,
    lastSyncedAt,
    pending,
    notice,
    act,
    rename,
    nameOf,
    refresh,
  };
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreState {
  const value = useContext(StoreContext);
  if (!value) throw new Error("useStore must be used inside <StoreProvider>");
  return value;
}
