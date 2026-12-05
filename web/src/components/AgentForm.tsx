"use client";

import { useState } from "react";
import type { Address } from "viem";
import { isAddress } from "@/lib/config";
import { amount, dateLabel, parseAmountInput } from "@/lib/format";
import { useStore, type AgentView } from "@/lib/store";
import { Field } from "./ui";

const DAY = 86_400;

/**
 * Sets an agent’s limits in one transaction. With no `agent` it adds a new one; with an `agent` it edits that agent.
 * Anyone but the owner sees it disabled.
 */
export function AgentForm({ agent }: { agent?: AgentView }) {
  const { act, rename, selectAgent, canAct, pending } = useStore();
  const editing = agent !== undefined;
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [cap, setCap] = useState(agent ? amount(agent.policy.dailyCap) : "");
  const [above, setAbove] = useState(agent ? amount(agent.policy.approveAbove) : "");
  const [ends, setEnds] = useState(editing ? "keep" : "7");
  const [touched, setTouched] = useState(false);

  const capValue = parseAmountInput(cap);
  const aboveValue = parseAmountInput(above, { allowZero: true });
  const target: Address | undefined = editing ? agent.address : isAddress(address.trim()) ? (address.trim() as Address) : undefined;

  const errors = {
    address: !editing && !target ? "Enter the agent’s full wallet address (0x and 40 characters)" : undefined,
    cap: capValue === null ? "Enter an amount above zero, up to 6 decimals" : undefined,
    above: aboveValue === null ? "Enter an amount (0 asks you about every payment)" : undefined,
  };
  const valid = !errors.address && !errors.cap && !errors.above;

  const unchanged =
    editing &&
    ends === "keep" &&
    capValue === agent.policy.dailyCap &&
    aboveValue === agent.policy.approveAbove;

  const submit = async () => {
    setTouched(true);
    if (!valid || !target || capValue === null || aboveValue === null) return;
    const expiry = ends === "keep" && editing ? agent.policy.expiry : BigInt(Math.floor(Date.now() / 1000) + Number(ends) * DAY);
    const ok = await act(editing ? "Save limits" : "Add agent", (p) => p.setPolicy(target, capValue, aboveValue, expiry));
    if (ok && !editing) {
      if (name.trim()) rename(target, name);
      selectAgent(target);
      setAddress("");
      setName("");
      setTouched(false);
    }
  };

  const disabled = !canAct || pending !== undefined;
  return (
    <div className="stack">
      {!editing ? (
        <>
          <Field label="Agent wallet address" error={touched ? errors.address : undefined} hint="The address your agent signs payments with">
            {(id) => <input id={id} className="input" placeholder="0x…" value={address} onChange={(e) => setAddress(e.target.value)} disabled={disabled} autoCapitalize="off" spellCheck={false} aria-invalid={touched && !!errors.address} />}
          </Field>
          <Field label="Name (optional)" hint="Shown only in this browser">
            {(id) => <input id={id} className="input" placeholder="Scout" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} disabled={disabled} />}
          </Field>
        </>
      ) : null}
      <div className="grid2">
        <Field label="Daily cap (tUSD8)" error={touched ? errors.cap : undefined}>
          {(id) => <input id={id} className="input" inputMode="decimal" placeholder="100" value={cap} onChange={(e) => setCap(e.target.value)} disabled={disabled} aria-invalid={touched && !!errors.cap} />}
        </Field>
        <Field label="Ask me above (tUSD8)" error={touched ? errors.above : undefined}>
          {(id) => <input id={id} className="input" inputMode="decimal" placeholder="10" value={above} onChange={(e) => setAbove(e.target.value)} disabled={disabled} aria-invalid={touched && !!errors.above} />}
        </Field>
      </div>
      <Field label="Access ends" hint={editing && ends === "keep" ? `Currently ${dateLabel(agent.policy.expiry)}` : "After this the agent can’t pay"}>
        {(id) => (
          <select id={id} className="input" value={ends} onChange={(e) => setEnds(e.target.value)} disabled={disabled}>
            {editing ? <option value="keep">Keep current</option> : null}
            <option value="1">In 1 day</option>
            <option value="7">In 7 days</option>
            <option value="14">In 14 days</option>
            <option value="30">In 30 days</option>
          </select>
        )}
      </Field>
      <button className="btn pri" disabled={disabled || unchanged} onClick={() => void submit()}>
        {pending === (editing ? "Save limits" : "Add agent") ? "Confirm in your wallet…" : editing ? "Save limits" : "Add agent"}
      </button>
      {!canAct ? <span className="hint">Connect the owner wallet to change limits.</span> : null}
    </div>
  );
}
