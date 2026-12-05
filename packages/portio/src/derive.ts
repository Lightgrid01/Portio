import type { Address } from "viem";
import type { PayeeEvent, PolicyEvent, RevokeEvent } from "./types";

const same = (a: Address, b: Address): boolean => a.toLowerCase() === b.toLowerCase();
const ZERO = "0x0000000000000000000000000000000000000000";

/** Agents an owner has ever set limits for, in the order they were first set up. */
export function deriveAgents(policies: readonly PolicyEvent[], owner: Address): Address[] {
  const seen = new Map<string, Address>();
  for (const p of policies) {
    if (same(p.owner, owner) && !seen.has(p.agent.toLowerCase())) seen.set(p.agent.toLowerCase(), p.agent);
  }
  return [...seen.values()];
}

/** Payees an owner has ever configured for an agent, with whether each is currently allowed (latest event wins). */
export function derivePayees(
  payees: readonly PayeeEvent[],
  owner: Address,
  agent: Address,
): Array<{ payee: Address; allowed: boolean }> {
  const latest = new Map<string, { payee: Address; allowed: boolean }>();
  const ordered = [...payees].sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );
  for (const e of ordered) {
    if (same(e.owner, owner) && same(e.agent, agent)) latest.set(e.payee.toLowerCase(), { payee: e.payee, allowed: e.allowed });
  }
  return [...latest.values()];
}

/** Whether the owner’s latest revoke-all event switched every agent off. Per-agent state is read with `policyOf`. */
export function deriveAllRevoked(revokes: readonly RevokeEvent[], owner: Address): boolean {
  let state = false;
  const ordered = [...revokes].sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );
  for (const e of ordered) if (same(e.owner, owner) && e.agent === ZERO) state = e.revoked;
  return state;
}
