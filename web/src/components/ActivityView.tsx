"use client";

import { useState } from "react";
import { useStore } from "@/lib/store";
import { Onboarding } from "./Onboarding";
import { PaymentRow } from "./ui";

const FILTERS = ["all", "approved", "held", "blocked", "rejected"] as const;
type Filter = (typeof FILTERS)[number];

export function ActivityView() {
  const { owner, payments, loading } = useStore();
  const [filter, setFilter] = useState<Filter>("all");

  if (!owner) return <Onboarding />;

  const shown = payments.filter((p) => filter === "all" || p.status.toLowerCase() === filter);
  return (
    <>
      <h1>Activity</h1>
      <p className="sub">Every decision Portio made, with the transaction that proves it.</p>
      <div className="tabs" role="group" aria-label="Filter by outcome">
        {FILTERS.map((f) => (
          <button key={f} className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f[0]?.toUpperCase()}{f.slice(1)}
          </button>
        ))}
      </div>
      <div className="card">
        {loading && payments.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Loading from the Aevum network…</p>
        ) : shown.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>{payments.length === 0 ? "No payments yet." : "Nothing in this filter."}</p>
        ) : (
          shown.map((p) => <PaymentRow key={p.id.toString()} payment={p} />)
        )}
      </div>
    </>
  );
}
