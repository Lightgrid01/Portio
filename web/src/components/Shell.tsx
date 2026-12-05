"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { chain } from "@/lib/config";
import { shortAddress } from "@/lib/format";
import { useStore } from "@/lib/store";
import { useWallet } from "@/lib/wallet";
import { Icon, Logo, type IconName } from "./ui";
import { ActivityView } from "./ActivityView";
import { HomeView } from "./HomeView";
import { LimitsView } from "./LimitsView";

const VIEWS = ["home", "activity", "limits"] as const;
type View = (typeof VIEWS)[number];
const LABELS: Record<View, { label: string; icon: IconName }> = {
  home: { label: "Home", icon: "home" },
  activity: { label: "Activity", icon: "feed" },
  limits: { label: "Limits", icon: "limits" },
};

function useView(): [View, (view: View) => void] {
  const [view, setView] = useState<View>("home");
  useEffect(() => {
    const sync = () => {
      const hash = window.location.hash.slice(1);
      setView((VIEWS as readonly string[]).includes(hash) ? (hash as View) : "home");
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = useCallback((next: View) => {
    window.location.hash = next;
    window.scrollTo(0, 0);
  }, []);
  return [view, go];
}

function WalletMenu() {
  const wallet = useWallet();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | undefined>();

  const connect = async (option?: (typeof wallet.options)[number]) => {
    setMessage(undefined);
    try {
      await wallet.connect(option);
      setOpen(false);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Couldn’t connect");
    }
  };

  if (!wallet.account) {
    return (
      <div className="relative">
        <button className="btn pri sm" disabled={wallet.connecting} onClick={() => (wallet.options.length > 1 ? setOpen(!open) : void connect())}>
          {wallet.connecting ? "Connecting…" : "Connect wallet"}
        </button>
        {open ? (
          <div className="menu" role="menu">
            {wallet.options.map((option) => (
              <button key={option.id} role="menuitem" onClick={() => void connect(option)}>{option.name}</button>
            ))}
          </div>
        ) : null}
        {message ? <div className="menu"><span className="hint bad">{message}</span></div> : null}
      </div>
    );
  }

  return (
    <div className="relative">
      <button className="btn sec sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {wallet.ready ? shortAddress(wallet.account) : "Wrong network"}
      </button>
      {open ? (
        <div className="menu" role="menu">
          <span className="muted" style={{ padding: "6px 12px" }}>{wallet.walletName} · {shortAddress(wallet.account)}</span>
          {!wallet.ready ? (
            <button role="menuitem" onClick={() => void wallet.switchNetwork().then(() => setOpen(false)).catch((e: unknown) => setMessage(e instanceof Error ? e.message : "Couldn’t switch network"))}>
              Switch to {chain.name}
            </button>
          ) : null}
          <button role="menuitem" onClick={() => { wallet.disconnect(); setOpen(false); }}>Disconnect</button>
          {message ? <span className="hint bad" style={{ padding: "6px 12px" }}>{message}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function SyncIndicator() {
  const { syncing, error } = useStore();
  const state = error ? "err" : syncing ? "sync" : "";
  return (
    <span className={`live ${state}`} role="status">
      <i />
      {error ? "Offline" : syncing ? "Syncing" : "Live"}
    </span>
  );
}

function Notice() {
  const { notice } = useStore();
  return (
    <div className={`toast ${notice?.kind === "error" ? "error" : ""} ${notice ? "on" : ""}`} role="status" aria-live="polite">
      {notice ? <span>{notice.message}</span> : null}
      {notice?.href ? <a href={notice.href} target="_blank" rel="noreferrer">View tx</a> : null}
    </div>
  );
}

export function Shell(): ReactNode {
  const [view, go] = useView();
  return (
    <div className="app">
      <nav className="nav" aria-label="Main">
        {VIEWS.map((v) => (
          <button key={v} {...(view === v ? { "aria-current": "page" as const } : {})} onClick={() => go(v)}>
            <Icon name={LABELS[v].icon} />
            {LABELS[v].label}
          </button>
        ))}
      </nav>
      <main>
        <div className="topbar">
          <div className="brand"><Logo />Portio</div>
          <div className="row">
            <SyncIndicator />
            <WalletMenu />
          </div>
        </div>
        {view === "home" ? <HomeView go={go} /> : view === "activity" ? <ActivityView /> : <LimitsView />}
      </main>
      <Notice />
    </div>
  );
}
