"use client";

import { useEffect, useState } from "react";
import { erc20Abi, type Address } from "viem";
import { faucetUrl, isAddress } from "@/lib/config";
import { amount, parseAmountInput } from "@/lib/format";
import { publicClient, reader, useStore, type AgentView } from "@/lib/store";
import { useWallet } from "@/lib/wallet";
import { AgentForm } from "./AgentForm";
import { AgentSwitcher } from "./HomeView";
import { Onboarding } from "./Onboarding";
import { AddressLink, Field, Toggle } from "./ui";

/** The connected wallet’s own tUSD8, so the Fund box can say how much is available. */
function useWalletBalance(): bigint | undefined {
  const { account } = useWallet();
  const { lastSyncedAt } = useStore();
  const [balance, setBalance] = useState<bigint | undefined>();
  useEffect(() => {
    if (!account) {
      setBalance(undefined);
      return;
    }
    let cancelled = false;
    void reader
      .token()
      .then((token) => publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] }))
      .then((value) => !cancelled && setBalance(value))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [account, lastSyncedAt]);
  return balance;
}

function FundCard({ agent }: { agent: AgentView }) {
  const { act, canAct, pending } = useStore();
  const walletBalance = useWalletBalance();
  const [fundText, setFundText] = useState("");
  const [withdrawText, setWithdrawText] = useState("");
  const fundValue = parseAmountInput(fundText);
  const withdrawValue = parseAmountInput(withdrawText);
  const busy = pending !== undefined || !canAct;

  const overWallet = fundValue !== null && walletBalance !== undefined && fundValue > walletBalance;
  const overFunded = withdrawValue !== null && withdrawValue > agent.balance;

  return (
    <div className="card stack">
      <h2 style={{ margin: 0 }}>Money</h2>
      <div className="muted">Funded for {agent.name}: <b style={{ color: "var(--tx)" }}>{amount(agent.balance)} tUSD8</b></div>
      <Field label="Add funds (tUSD8)" hint={walletBalance !== undefined ? `Your wallet has ${amount(walletBalance)} tUSD8. The first time, your wallet asks twice: allow, then fund.` : "Connect the owner wallet to fund."} error={overWallet ? "That’s more than your wallet holds" : undefined}>
        {(id) => (
          <div className="row">
            <input id={id} className="input grow" inputMode="decimal" placeholder="5" value={fundText} onChange={(e) => setFundText(e.target.value)} disabled={busy} />
            <button className="btn pri" disabled={busy || fundValue === null || overWallet} onClick={() => fundValue !== null && void act("Fund agent", (p) => p.fund(agent.address, fundValue)).then((ok) => ok && setFundText(""))}>
              {pending === "Fund agent" ? "Confirm…" : "Fund"}
            </button>
          </div>
        )}
      </Field>
      <Field label="Take funds back (tUSD8)" hint="Only unreserved money can be withdrawn." error={overFunded ? "That’s more than is available" : undefined}>
        {(id) => (
          <div className="row">
            <input id={id} className="input grow" inputMode="decimal" placeholder="0" value={withdrawText} onChange={(e) => setWithdrawText(e.target.value)} disabled={busy} />
            <button className="btn sec" disabled={busy || withdrawValue === null || overFunded} onClick={() => withdrawValue !== null && void act("Withdraw", (p) => p.withdraw(agent.address, withdrawValue)).then((ok) => ok && setWithdrawText(""))}>
              Withdraw
            </button>
          </div>
        )}
      </Field>
      <a href={faucetUrl} target="_blank" rel="noreferrer" className="hint">Need test tokens? Open the faucet</a>
    </div>
  );
}

function PayeesCard({ agent }: { agent: AgentView }) {
  const { act, rename, canAct, pending } = useStore();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [touched, setTouched] = useState(false);
  const disabled = !canAct || pending !== undefined;
  const addressError = touched && !isAddress(address.trim()) ? "Enter a full wallet address: 0x and 40 characters" : undefined;
  const known = agent.payees.some((p) => p.address.toLowerCase() === address.trim().toLowerCase());

  const add = async () => {
    setTouched(true);
    if (!isAddress(address.trim())) return;
    const payee = address.trim() as Address;
    const ok = await act("Add payee", (p) => p.setPayee(agent.address, payee, true));
    if (ok) {
      if (name.trim()) rename(payee, name);
      setName("");
      setAddress("");
      setTouched(false);
    }
  };

  return (
    <div className="card">
      <h2>Allowed payees</h2>
      <p className="muted" style={{ marginTop: -4 }}>{agent.name} can only pay wallets on this list.</p>
      {agent.payees.length === 0 ? <p className="muted">No payees yet, so every payment will be blocked.</p> : null}
      {agent.payees.map((p) => (
        <div className="payee" key={p.address}>
          <div className="grow"><b>{p.name}</b><div><AddressLink address={p.address} /></div></div>
          <Toggle label={`Allow ${p.name}`} checked={p.allowed} disabled={disabled} onChange={(next) => void act(next ? "Allow payee" : "Remove payee", (portio) => portio.setPayee(agent.address, p.address, next))} />
        </div>
      ))}
      <div className="stack" style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
        <input className="input" placeholder="Payee name (optional)" aria-label="Payee name" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} disabled={disabled} />
        <input className="input" placeholder="Wallet address 0x…" aria-label="Payee wallet address" value={address} onChange={(e) => setAddress(e.target.value)} disabled={disabled} aria-invalid={!!addressError} autoCapitalize="off" spellCheck={false} />
        {addressError ? <span className="hint bad" role="alert">{addressError}</span> : null}
        {known ? <span className="hint">This payee is already on the list. Use its switch above.</span> : null}
        <button className="btn pri sm" disabled={disabled} onClick={() => void add()}>Add payee</button>
      </div>
    </div>
  );
}

export function LimitsView() {
  const { owner, agents, selected, canAct, allStopped, act, pending, loading } = useStore();

  if (!owner) return <Onboarding />;
  if (loading && agents.length === 0) return <div className="skeleton" />;

  if (!selected) {
    return (
      <>
        <h1>Add an agent</h1>
        <p className="sub">Give it its own wallet, then set how much it may spend.</p>
        <div className="card"><AgentForm /></div>
      </>
    );
  }

  const disabled = !canAct || pending !== undefined;
  return (
    <>
      <AgentSwitcher />
      <h1>{selected.name}’s limits</h1>
      <p className="sub">{canAct ? "Changes apply to the next payment." : "Read-only. Connect the owner wallet to change anything."}</p>

      <div className="card">
        <div className="row sp">
          <div className="grow">
            <b>Agent active</b>
            <div className="muted">{allStopped ? "All your agents are stopped (see below)" : "Turn off to block every payment from this agent"}</div>
          </div>
          <Toggle label="Agent active" checked={selected.status !== "paused"} disabled={disabled || allStopped} onChange={(next) => void act(next ? "Resume agent" : "Pause agent", (p) => (next ? p.restore(selected.address) : p.revoke(selected.address)))} />
        </div>
      </div>

      <div className="card">
        <h2>Spending limits</h2>
        <AgentForm key={`${selected.address}-${selected.policy.dailyCap}-${selected.policy.approveAbove}-${selected.policy.expiry}`} agent={selected} />
      </div>

      <FundCard key={`fund-${selected.address}`} agent={selected} />
      <PayeesCard key={`payees-${selected.address}`} agent={selected} />

      <div className={`card ${allStopped ? "blocked" : ""}`}>
        <div className="row sp">
          <div className="grow">
            <b>{allStopped ? "All agents stopped" : "Stop all agents"}</b>
            <div className="muted">One transaction blocks every agent you fund.</div>
          </div>
          <button className={`btn sm ${allStopped ? "pri" : "bad"}`} disabled={disabled} onClick={() => void act(allStopped ? "Resume all" : "Stop all", (p) => (allStopped ? p.restoreAll() : p.revokeAll()))}>
            {allStopped ? "Resume all" : "Stop all"}
          </button>
        </div>
      </div>

      {canAct ? (
        <details className="card">
          <summary style={{ cursor: "pointer", fontWeight: 500 }}>Add another agent</summary>
          <div style={{ marginTop: 14 }}><AgentForm /></div>
        </details>
      ) : null}
    </>
  );
}
