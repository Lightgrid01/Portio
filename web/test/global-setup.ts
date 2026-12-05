import { readFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createPublicClient, createWalletClient, defineChain, getContractAddress, http, parseAbi, type Abi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const PORT = 8601;
const RPC = `http://127.0.0.1:${PORT}`;
// Anvil’s public development key #0. It only ever signs on this throwaway local chain.
const DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
let anvil: ChildProcess | undefined;

const artifact = (path: string): { abi: Abi; bytecode: Hex } => {
  const json = JSON.parse(readFileSync(new URL(`../../contracts/out/${path}`, import.meta.url), "utf8")) as { abi: Abi; bytecode: { object: Hex } };
  return { abi: json.abi, bytecode: json.bytecode.object };
};

async function waitForRpc(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("anvil did not start. Install Foundry and run `forge build` in /contracts first.");
}

/** Local chain with Aevum’s chain id, a mock token and Portio deployed, so the real UI can run against real contract code. */
export async function setup(): Promise<void> {
  anvil = spawn("anvil", ["--port", String(PORT), "--chain-id", "44005", "--hardfork", "shanghai", "--silent"], { stdio: "ignore" });
  await waitForRpc();

  const chain = defineChain({ id: 44005, name: "Local Aevum", nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
  const account = privateKeyToAccount(DEPLOYER_KEY);
  const publicClient = createPublicClient({ chain, transport: http() });
  const wallet = createWalletClient({ account, chain, transport: http() });

  const mock = artifact("Portio.t.sol/MockUSD.json");
  const portio = artifact("Portio.sol/Portio.json");
  const token = getContractAddress({ from: account.address, nonce: 0n });
  await publicClient.waitForTransactionReceipt({ hash: await wallet.deployContract({ abi: mock.abi, bytecode: mock.bytecode }) });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: await wallet.deployContract({ abi: portio.abi, bytecode: portio.bytecode, args: [token] }) });
  const mint = parseAbi(["function mint(address to, uint256 amount)"]);
  await publicClient.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: token, abi: mint, functionName: "mint", args: [account.address, 1_000_000_000n] }) });

  process.env.NEXT_PUBLIC_RPC_URL = RPC;
  process.env.NEXT_PUBLIC_PORTIO_ADDRESS = receipt.contractAddress as string;
  process.env.NEXT_PUBLIC_PORTIO_DEPLOY_BLOCK = receipt.blockNumber.toString();
}

export async function teardown(): Promise<void> {
  anvil?.kill();
}
