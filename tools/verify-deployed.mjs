#!/usr/bin/env node
// Proves a deployed contract was built from this repository's source.
// Fetches the runtime bytecode from an RPC and compares it with the Foundry build output,
// ignoring the immutable slots (the constructor arguments baked into the code, such as the token address).
//
//   node tools/verify-deployed.mjs <address> [rpcUrl] [artifact]
//
// Needs `forge build` in /contracts first. The explorer's own verification does not work on Aevum testnet.
import { readFileSync } from "node:fs";
import net from "node:net";

// Node tries each address for only 250 ms by default, which is too short on slow connections and ends in ETIMEDOUT.
net.setDefaultAutoSelectFamilyAttemptTimeout(5000);

const [address, rpc = "https://rpc-test.qday.info", artifactPath = "contracts/out/Portio.sol/Portio.json"] = process.argv.slice(2);
if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? "")) {
  console.error("usage: node tools/verify-deployed.mjs <address> [rpcUrl] [artifactPath]");
  process.exit(2);
}

const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
const expected = artifact.deployedBytecode.object.toLowerCase().replace(/^0x/, "");

// Public RPCs and slow links drop requests now and then, so try a few times before giving up.
async function getCode() {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [address, "latest"] }),
        signal: AbortSignal.timeout(30_000),
      });
      return await res.json();
    } catch (e) {
      lastError = e;
      console.error(`Attempt ${attempt} could not reach ${rpc} (${e.cause?.code ?? e.name}).${attempt < 4 ? " Retrying…" : ""}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  console.error("Could not reach the RPC. Check your connection, or pass another RPC URL as the second argument.");
  process.exit(2);
}
const json = await getCode();
if (json.error) {
  console.error("RPC error:", json.error.message);
  process.exit(2);
}
const actual = String(json.result).toLowerCase().replace(/^0x/, "");
if (actual === "") {
  console.error(`No contract code at ${address}.`);
  process.exit(1);
}

// Blank out each immutable slot (offsets are in bytes) on both sides before comparing.
const blank = (hex) => {
  const chars = hex.split("");
  for (const refs of Object.values(artifact.deployedBytecode.immutableReferences ?? {})) {
    for (const { start, length } of refs) chars.fill("0", start * 2, (start + length) * 2);
  }
  return chars.join("");
};

if (actual.length !== expected.length) {
  console.error(`MISMATCH: deployed code is ${actual.length / 2} bytes, the build is ${expected.length / 2} bytes.`);
  process.exit(1);
}
// The compiler appends a metadata hash (swarm/ipfs). It changes with the source path, so it is compared last
// and reported separately rather than treated as a code difference.
const metaLen = parseInt(expected.slice(-4), 16) * 2 + 4;
const body = (hex) => blank(hex).slice(0, hex.length - metaLen);
const codeSame = body(actual) === body(expected);
const metaSame = actual.slice(-metaLen) === expected.slice(-metaLen);

if (codeSame) {
  console.log(`MATCH: the code at ${address} is exactly what contracts/src builds to (${actual.length / 2} bytes).`);
  if (!metaSame) console.log("Note: only the compiler metadata hash differs (it depends on file paths and comments), not the logic.");
  process.exit(0);
}
console.error("MISMATCH: the deployed code differs from this repository's build.");
process.exit(1);
