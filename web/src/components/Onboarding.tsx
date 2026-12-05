"use client";

import { useState } from "react";
import { faucetUrl, isAddress } from "@/lib/config";
import { useStore } from "@/lib/store";
import { useWallet } from "@/lib/wallet";
import { Logo } from "./ui";

/** Shown when there is no wallet connected and no wallet to watch. */
export function Onboarding() {
  const wallet = useWallet();
  const { setWatchOwner } = useStore();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>();

  const watch = () => {
    const value = text.trim();
    if (!isAddress(value)) {
      setError("Enter a full wallet address: 0x and 40 characters");
      return;
    }
    setError(undefined);
    setWatchOwner(value);
  };

  return (
    <>
      <h1>Give your AI agent a budget it can’t break</h1>
      <p className="sub">Portio sets spending limits on the blockchain. Every payment your agent tries is approved, held for you, or blocked, and each one gets a transaction you can check.</p>
      <div className="card stack">
        <div className="row"><Logo size={40} /><b>Connect the wallet that funds your agents</b></div>
        <button className="btn pri" disabled={wallet.connecting} onClick={() => void wallet.connect().catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn’t connect"))}>
          {wallet.connecting ? "Connecting…" : "Connect wallet"}
        </button>
        <span className="hint">You’ll need a little tQDAY for gas and some tUSD8 to fund an agent. <a href={faucetUrl} target="_blank" rel="noreferrer">Get test tokens</a></span>
      </div>
      <div className="card stack">
        <b>Or just look around</b>
        <span className="hint">Paste any wallet address to watch its agents. This is read-only.</span>
        <div className="row">
          <input className="input grow" placeholder="0x…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Wallet address to watch" aria-invalid={!!error} autoCapitalize="off" spellCheck={false} />
          <button className="btn sec" onClick={watch}>Watch</button>
        </div>
        {error ? <span className="hint bad" role="alert">{error}</span> : null}
      </div>
    </>
  );
}
