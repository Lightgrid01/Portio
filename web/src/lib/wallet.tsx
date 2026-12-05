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
import { createWalletClient, custom, getAddress, numberToHex, type Address, type WalletClient } from "viem";
import { chain } from "./config";

/** The slice of EIP-1193 this app uses. */
export interface Eip1193Provider {
  request(args: { method: string; params?: readonly unknown[] | object }): Promise<unknown>;
  on?(event: string, listener: (...args: never[]) => void): void;
  removeListener?(event: string, listener: (...args: never[]) => void): void;
}

export interface WalletOption {
  id: string;
  name: string;
  icon?: string;
  provider: Eip1193Provider;
}

interface Eip6963Detail {
  info: { uuid: string; name: string; icon: string; rdns: string };
  provider: Eip1193Provider;
}

interface WalletState {
  options: WalletOption[];
  account: Address | undefined;
  chainId: number | undefined;
  walletName: string | undefined;
  connecting: boolean;
  /** True when a wallet is connected and set to Aevum testnet. */
  ready: boolean;
  walletClient: WalletClient | undefined;
  connect(option?: WalletOption): Promise<void>;
  disconnect(): void;
  switchNetwork(): Promise<void>;
}

const STORAGE_KEY = "portio:wallet:v1";
const WalletContext = createContext<WalletState | null>(null);

const toChainId = (value: unknown): number | undefined => {
  if (typeof value === "string") return Number.parseInt(value, value.startsWith("0x") ? 16 : 10);
  return typeof value === "number" ? value : undefined;
};

const firstAccount = (value: unknown): Address | undefined => {
  if (!Array.isArray(value) || typeof value[0] !== "string") return undefined;
  return getAddress(value[0]);
};

const readStored = (): string | null => {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

const writeStored = (id: string | null): void => {
  try {
    if (id) window.localStorage.setItem(STORAGE_KEY, id);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage can be unavailable (private mode); the wallet still works */
  }
};

export function WalletProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<WalletOption[]>([]);
  const [active, setActive] = useState<WalletOption | undefined>();
  const [account, setAccount] = useState<Address | undefined>();
  const [chainId, setChainId] = useState<number | undefined>();
  const [connecting, setConnecting] = useState(false);
  const restored = useRef(false);

  // Discover wallets (EIP-6963), falling back to window.ethereum for older wallets.
  useEffect(() => {
    const found = new Map<string, WalletOption>();
    const publish = () => setOptions([...found.values()]);
    const onAnnounce = (event: Event) => {
      const detail = (event as CustomEvent<Eip6963Detail>).detail;
      if (!detail?.info || !detail.provider) return;
      found.set(detail.info.uuid, { id: detail.info.rdns || detail.info.uuid, name: detail.info.name, icon: detail.info.icon, provider: detail.provider });
      publish();
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const fallback = window.setTimeout(() => {
      const injected = (window as unknown as { ethereum?: Eip1193Provider }).ethereum;
      if (found.size === 0 && injected) {
        found.set("injected", { id: "injected", name: "Browser wallet", provider: injected });
        publish();
      }
    }, 400);
    return () => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      window.clearTimeout(fallback);
    };
  }, []);

  // Follow account and network changes made inside the wallet.
  useEffect(() => {
    const provider = active?.provider;
    if (!provider?.on) return;
    const onAccounts = (accounts: unknown) => {
      const next = firstAccount(accounts);
      setAccount(next);
      if (!next) {
        setActive(undefined);
        writeStored(null);
      }
    };
    const onChain = (id: unknown) => setChainId(toChainId(id));
    provider.on("accountsChanged", onAccounts as (...args: never[]) => void);
    provider.on("chainChanged", onChain as (...args: never[]) => void);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts as (...args: never[]) => void);
      provider.removeListener?.("chainChanged", onChain as (...args: never[]) => void);
    };
  }, [active]);

  const attach = useCallback(async (option: WalletOption, interactive: boolean): Promise<void> => {
    const accounts = await option.provider.request({ method: interactive ? "eth_requestAccounts" : "eth_accounts" });
    const next = firstAccount(accounts);
    if (!next) return;
    setActive(option);
    setAccount(next);
    setChainId(toChainId(await option.provider.request({ method: "eth_chainId" })));
    writeStored(option.id);
  }, []);

  // Reconnect quietly to the wallet used last time, without opening a prompt.
  useEffect(() => {
    if (restored.current || options.length === 0) return;
    const id = readStored();
    const option = options.find((o) => o.id === id);
    if (!option) return;
    restored.current = true;
    void attach(option, false).catch(() => writeStored(null));
  }, [options, attach]);

  const connect = useCallback(
    async (option?: WalletOption): Promise<void> => {
      const choice = option ?? options[0];
      if (!choice) throw new Error("No wallet found. Install a browser wallet such as OKX Wallet or MetaMask.");
      setConnecting(true);
      try {
        await attach(choice, true);
      } finally {
        setConnecting(false);
      }
    },
    [options, attach],
  );

  const disconnect = useCallback(() => {
    setActive(undefined);
    setAccount(undefined);
    setChainId(undefined);
    writeStored(null);
  }, []);

  const switchNetwork = useCallback(async (): Promise<void> => {
    const provider = active?.provider;
    if (!provider) return;
    const hexId = numberToHex(chain.id);
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
    } catch (error) {
      // 4902: the wallet doesn't know this network yet, so add it.
      if ((error as { code?: number }).code !== 4902) throw error;
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: hexId,
            chainName: chain.name,
            nativeCurrency: chain.nativeCurrency,
            rpcUrls: chain.rpcUrls.default.http,
            blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : undefined,
          },
        ],
      });
    }
    setChainId(toChainId(await provider.request({ method: "eth_chainId" })));
  }, [active]);

  const walletClient = useMemo(
    () => (active && account ? createWalletClient({ account, chain, transport: custom(active.provider) }) : undefined),
    [active, account],
  );

  const value: WalletState = {
    options,
    account,
    chainId,
    walletName: active?.name,
    connecting,
    ready: account !== undefined && chainId === chain.id,
    walletClient,
    connect,
    disconnect,
    switchNetwork,
  };
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletState {
  const value = useContext(WalletContext);
  if (!value) throw new Error("useWallet must be used inside <WalletProvider>");
  return value;
}
