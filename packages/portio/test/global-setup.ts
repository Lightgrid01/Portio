import { spawn, type ChildProcess } from "node:child_process";

export const ANVIL_PORT = 8599;
let anvil: ChildProcess | undefined;

async function waitForRpc(url: string, tries = 50): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("anvil did not start. Install Foundry (foundryup) and run `forge build` in /contracts first.");
}

/** Starts a local chain on the Shanghai hardfork, the same EVM version as Aevum. */
export async function setup(): Promise<void> {
  anvil = spawn("anvil", ["--port", String(ANVIL_PORT), "--hardfork", "shanghai", "--silent"], { stdio: "ignore" });
  await waitForRpc(`http://127.0.0.1:${ANVIL_PORT}`);
}

export async function teardown(): Promise<void> {
  anvil?.kill();
}
