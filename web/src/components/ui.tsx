"use client";

import { useId, useState, type ReactNode } from "react";
import { REASON_TEXT, type Decision } from "@portio/sdk";
import { explorerAddress, explorerTx } from "@/lib/config";
import { shortAddress, shortHash, timeAgo, amount } from "@/lib/format";
import { useStore } from "@/lib/store";

/** The Portio mark: a cap ring with a gap and an amber dot. */
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="26" fill="none" stroke="#A8D5A2" strokeWidth="9" strokeLinecap="round" strokeDasharray="118 45.4" transform="rotate(-60 50 50)" />
      <circle cx="50" cy="50" r="8" fill="#F2B84B" />
    </svg>
  );
}

const ICON_PATHS = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  feed: "M5 6h14M5 12h14M5 18h9",
  limits: "M5 7h9M18 7h1M5 17h1M10 17h9M14 4v6M8 14v6",
  agent: "M12 21v-8M12 13c-4 0-7-3-7-8 5 0 7 3 7 8zM12 13c0-4 2-6 6-6 0 4-2 6-6 6z",
} as const;
export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className="tgl" disabled={disabled} onClick={() => onChange(!checked)} />
  );
}

/** Progress ring showing how much of the daily cap is used. */
export function Ring({ fraction }: { fraction: number }) {
  const r = 19;
  const c = 2 * Math.PI * r;
  const f = Math.min(1, Math.max(0, fraction));
  return (
    <svg className="ring" viewBox="0 0 46 46" aria-hidden="true">
      <circle cx="23" cy="23" r={r} fill="none" stroke="#1F2A22" strokeWidth="4" />
      <circle cx="23" cy="23" r={r} fill="none" stroke="#A8D5A2" strokeWidth="4" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - f)} transform="rotate(-90 23 23)" />
    </svg>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | undefined; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <span className="hint bad" role="alert">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

export function AddressLink({ address, label }: { address: string; label?: string }) {
  return (
    <a href={explorerAddress(address)} target="_blank" rel="noreferrer" className="mono">
      {label ?? shortAddress(address)}
    </a>
  );
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a href={explorerTx(hash)} target="_blank" rel="noreferrer" className="mono">
      tx {shortHash(hash)}
    </a>
  );
}

export const statusClass = (status: Decision["status"]): string =>
  status === "Approved" ? "ok" : status === "Held" ? "hold" : status === "Blocked" ? "bad" : "";

function reasonText(d: Decision): string {
  if (d.status === "Held") return "Above your approval limit";
  if (d.status === "Rejected") return "You rejected it";
  if (d.status === "Approved") return "Within limits";
  return REASON_TEXT[d.reason];
}

/** One payment attempt with its current state. Held payments get Approve and Reject when the owner is connected. */
export function PaymentRow({ payment }: { payment: Decision }) {
  const { nameOf, blockTimes, canAct, act, pending } = useStore();
  const time = blockTimes.get(payment.blockNumber);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="item">
      <div className="row sp">
        <b>{amount(payment.amount)} tUSD8 to {nameOf(payment.to)}</b>
        <span className={`tag ${statusClass(payment.status)}`}>{payment.status}</span>
      </div>
      <div className="muted">
        {reasonText(payment)} · {nameOf(payment.agent)}
        {time !== undefined ? ` · ${timeAgo(time)}` : ` · block ${payment.blockNumber.toString()}`}
      </div>
      <TxLink hash={payment.txHash} />
      {payment.status === "Held" && canAct ? (
        <div className="row">
          <button className="btn pri sm" disabled={pending !== undefined || confirming} onClick={() => { setConfirming(true); void act("Approve payment", (p) => p.approveHeld(payment.id)).finally(() => setConfirming(false)); }}>
            Approve
          </button>
          <button className="btn sec sm" disabled={pending !== undefined || confirming} onClick={() => { setConfirming(true); void act("Reject payment", (p) => p.rejectHeld(payment.id)).finally(() => setConfirming(false)); }}>
            Reject
          </button>
        </div>
      ) : null}
    </div>
  );
}
