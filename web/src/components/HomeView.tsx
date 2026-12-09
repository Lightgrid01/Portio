"use client";

import { useStore, type AgentView } from "@/lib/store";
import { amount, dateLabel, shortAddress } from "@/lib/format";
import { AgentForm } from "./AgentForm";
import { Onboarding } from "./Onboarding";
import { AddressLink, Icon, PaymentRow, Ring, TxLink } from "./ui";
import { REASON_TEXT } from "@portio/sdk";

export function AgentSwitcher() {
  const { agents, selected, selectAgent } = useStore();
  if (agents.length < 2) return null;
  return (
    <div className="tabs" role="group" aria-label="Choose an agent">
      {agents.map((a) => (
        <button key={a.address} className="chip" aria-pressed={selected?.address === a.address} onClick={() => selectAgent(a.address)}>
          {a.name}
        </button>
      ))}
    </div>
  );
}

const headline = (agent: AgentView): string =>
  agent.status === "active" ? `${agent.name} is on a leash` : agent.status === "paused" ? `${agent.name} is paused` : `${agent.name}’s access has ended`;

const STATUS_TAG = { active: ["ok", "Active"], paused: ["bad", "Paused"], expired: ["hold", "Expired"] } as const;

export function HomeView({ go }: { go: (view: "activity" | "limits") => void }) {
  const store = useStore();
  const { owner, agents, selected, payments, loading, canAct, watching, setWatchOwner, watchOwner, error, progress } = store;

  if (!owner) return <Onboarding />;
  if (loading && agents.length === 0) {
    return (
      <>
        <div className="skeleton" />
        <div className="skeleton" />
        <p className="muted" role="status">
          Reading Portio’s history from the Aevum network{progress ? `: step ${progress.done} of ${progress.total}` : "…"}
        </p>
      </>
    );
  }

  const banner = watching ? (
    <div className="banner">
      Read-only view of <AddressLink address={owner} />. Connect that wallet to make changes.
      {watchOwner ? <> <button className="btn sec sm" style={{ marginLeft: 8 }} onClick={() => setWatchOwner(undefined)}>Stop watching</button></> : null}
    </div>
  ) : null;
  const offline = error ? <div className="banner bad" role="alert">Can’t reach the Aevum network right now. Showing the last data we have. {error}</div> : null;

  if (!selected) {
    return (
      <>
        {banner}
        {offline}
        <h1>{canAct ? "Set up your first agent" : "No agents here yet"}</h1>
        <p className="sub">{canAct ? "Give an agent its own wallet, then set how much it may spend and for how long." : "This wallet hasn’t set limits for any agent."}</p>
        {canAct ? <div className="card"><AgentForm /></div> : null}
      </>
    );
  }

  const spent = selected.policy.dailyCap > selected.remaining ? selected.policy.dailyCap - selected.remaining : 0n;
  const fraction = selected.policy.dailyCap === 0n ? 0 : Number((spent * 1000n) / selected.policy.dailyCap) / 1000;
  const mine = payments.filter((p) => p.agent.toLowerCase() === selected.address.toLowerCase());
  const waiting = mine.filter((p) => p.status === "Held");
  const lastBlocked = mine.find((p) => p.status === "Blocked");
  const [tagClass, tagText] = STATUS_TAG[selected.status];

  return (
    <>
      {banner}
      {offline}
      <AgentSwitcher />
      <h1>{headline(selected)}</h1>
      <p className="sub">Every payment {selected.name} tries is checked against your limits first.</p>

      <div className="card">
        <div className="row sp">
          <div className="row">
            <div className="avatar" style={{ color: "#A8D5A2" }}><Icon name="agent" size={26} /></div>
            <div>
              <b>{selected.name}</b>
              <div><AddressLink address={selected.address} label={shortAddress(selected.address)} /></div>
            </div>
          </div>
          <span className={`tag ${tagClass}`}>{tagText}</span>
        </div>
        <div className="muted" style={{ marginTop: 10 }}>Access ends {dateLabel(selected.policy.expiry)}</div>
      </div>

      <div className="card">
        <h2>Today’s allowance</h2>
        <div className="stats">
          <div className="stat"><div className="num"><Ring fraction={fraction} /></div><b>{amount(spent)}</b><span>Spent</span></div>
          <div className="stat"><div className="num"><b>{amount(selected.remaining)}</b></div><span>Left today</span></div>
          <div className="stat"><div className="num"><b>{amount(selected.held)}</b></div><span>On hold</span></div>
          <div className="stat"><div className="num"><b>{amount(selected.balance)}</b></div><span>Funded</span></div>
        </div>
        <div className="muted" style={{ marginTop: 12 }}>Daily cap {amount(selected.policy.dailyCap)} tUSD8 · asks you above {amount(selected.policy.approveAbove)}</div>
      </div>

      {waiting.length > 0 ? (
        <div className="card">
          <h2>Waiting for you</h2>
          {waiting.map((p) => <PaymentRow key={p.id.toString()} payment={p} />)}
        </div>
      ) : null}

      {lastBlocked ? (
        <div className="card blocked">
          <div className="row sp"><b>Payment refused</b><span className="tag bad">Blocked</span></div>
          <p style={{ margin: "8px 0 4px" }}>
            {amount(lastBlocked.amount)} tUSD8 to {store.nameOf(lastBlocked.to)}: {REASON_TEXT[lastBlocked.reason].toLowerCase()}.
          </p>
          <div><TxLink hash={lastBlocked.txHash} /> <span className="muted">· recorded on-chain</span></div>
        </div>
      ) : null}

      <div className="card">
        <div className="row sp"><h2 style={{ margin: 0 }}>Latest</h2>{mine.length > 4 ? <button className="btn sec sm" onClick={() => go("activity")}>See all</button> : null}</div>
        <div style={{ marginTop: 12 }}>
          {mine.length === 0
            ? <p className="muted" style={{ margin: 0 }}>No payments yet. When {selected.name} tries to pay, the decision shows up here within seconds.</p>
            : mine.slice(0, 4).map((p) => <PaymentRow key={p.id.toString()} payment={p} />)}
        </div>
      </div>
    </>
  );
}
