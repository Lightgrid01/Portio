# Portio contracts

On-chain spending allowances for AI agents on the Aevum testnet (QDay). The owner funds an agent in tUSD8 and sets limits. The contract approves, holds or blocks every payment the agent attempts. A blocked payment does not revert, so the refusal is itself an on-chain event with a tx hash.

## How a payment is decided (`pay`)

| Order | Check | Result |
| --- | --- | --- |
| 1 | amount is zero | Blocked: InvalidAmount |
| 2 | no allowance set for this agent | Blocked: NoAllowance |
| 3 | agent or owner revoked | Blocked: Revoked |
| 4 | past expiry | Blocked: Expired |
| 5 | payee not on the allowlist | Blocked: NotAllowlisted |
| 6 | more than the funded balance | Blocked: InsufficientBalance |
| 7 | would pass the daily cap (UTC day) | Blocked: CapExceeded |
| 8 | above the approve-above threshold | Held: funds reserved, owner decides |
| 9 | otherwise | Approved: paid immediately |

Every outcome emits `Decision(id, owner, agent, to, amount, status, reason)`. The owner resolves a Held payment with `approveHeld(id)` (still bound by the daily cap, revocation and the payee allowlist) or `rejectHeld(id)` (funds return to the agent's balance).

## Owner functions
`setPolicy`, `setPayee`, `fund`, `withdraw`, `revoke`, `restore`, `revokeAll`, `restoreAll`, `approveHeld`, `rejectHeld`.
Policies are keyed by `msg.sender` as owner, so an agent cannot touch anyone else's allowance.

## Network
Aevum testnet, chain id 44005, RPC `https://rpc-test.qday.info`, tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals), gas token tQDAY.

## Develop
```sh
git init   # skip if this is already a git repo
forge install foundry-rs/forge-std --no-git
forge test
PRIVATE_KEY=... forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info --broadcast
```

## Known limits
- Fee-on-transfer and rebasing tokens are not supported.
- A token transfer that reverts (for example a blocked recipient) reverts the whole `pay` call.
- The daily window is a UTC calendar day, not a rolling 24 hours.
- `approveHeld` does not re-check expiry: the owner can still approve a held payment after the agent's access has ended.
- Not audited. Testnet only.
