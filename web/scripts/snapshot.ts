/**
 * Saves every Portio event up to now into src/lib/snapshot.json, which ships with the app.
 * Without it, a first-time visitor's browser would read the contract's whole history from the deploy block
 * (Aevum allows 1,000 blocks per request), which is slow. With it, the app starts from the snapshot and only
 * reads the blocks since. Re-run it, commit the file and push whenever you want the snapshot fresher
 * (for example just before the demo).
 *
 *   pnpm snapshot
 */
import { writeFileSync } from "node:fs";
import net from "node:net";
import { createPublicClient, http } from "viem";
import { createPortio } from "@portio/sdk";
import { chain, deployBlock, portioAddress } from "../src/lib/config";

net.setDefaultAutoSelectFamilyAttemptTimeout(5000); // Node's default of 250 ms is too short on slow connections

const client = createPublicClient({ chain, transport: http(undefined, { retryCount: 6, retryDelay: 1000, timeout: 60_000 }) });
const portio = createPortio({ address: portioAddress, publicClient: client, deployBlock });

const head = await client.getBlockNumber({ cacheTime: 0 });
console.log(`Reading Portio events from block ${deployBlock} to ${head} (${((head - deployBlock) / 1000n + 1n).toString()} requests)…`);

const scan = await portio.scanEvents({
  toBlock: head,
  concurrency: 4,
  onProgress: (done, total) => process.stdout.write(`\r  ${done} of ${total}`),
});

const text = JSON.stringify(
  { version: 1, address: portioAddress, ...scan },
  (_key, value: unknown) => (typeof value === "bigint" ? { __bigint: value.toString() } : value),
);
writeFileSync(new URL("../src/lib/snapshot.json", import.meta.url), text);
console.log(
  `\nSaved ${scan.decisions.length} decisions, ${scan.policies.length} policies, ${scan.payees.length} payee changes up to block ${scan.toBlock}.`,
);
