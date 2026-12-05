import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, defineChain, getContractAddress, http, parseAbi, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createPortio } from "@portio/sdk";
import { Providers } from "@/app/providers";
import { Shell } from "@/components/Shell";

const RPC = process.env.NEXT_PUBLIC_RPC_URL as string;
const PORTIO = process.env.NEXT_PUBLIC_PORTIO_ADDRESS as Address;
const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as Address; // anvil #0 (unlocked on the local chain)
const AGENT_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const; // anvil #1
const AGENT = privateKeyToAccount(AGENT_KEY).address;
const ATLAS = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc" as Address; // anvil #5
const STRANGER = "0x976EA74026E726554dB657fA54763abd0C3a0aa9" as Address; // anvil #6
const TOKEN = getContractAddress({ from: OWNER, nonce: 0n });
const SLOW = { timeout: 25_000 };

const chain = defineChain({ id: 44005, name: "Local Aevum", nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const publicClient = createPublicClient({ chain, transport: http() });

async function rpc(method: string, params: unknown): Promise<unknown> {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const json = (await res.json()) as { result?: unknown; error?: { message: string; code: number } };
  if (json.error) throw Object.assign(new Error(json.error.message), { code: json.error.code });
  return json.result;
}

/** A wallet that signs with anvil’s unlocked account #0, like MetaMask would with the owner’s key. */
const mockWallet = {
  request: async ({ method, params }: { method: string; params?: unknown }): Promise<unknown> => {
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [OWNER];
    if (method === "eth_chainId") return "0xabe5"; // 44005
    if (method === "wallet_switchEthereumChain") return null;
    return rpc(method, params ?? []);
  },
  on: () => undefined,
  removeListener: () => undefined,
};

const click = (name: string | RegExp, index = 0) => fireEvent.click(screen.getAllByRole("button", { name })[index] as HTMLElement);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const refreshNow = () => act(async () => { window.dispatchEvent(new Event("focus")); });

describe("Portio app against a local chain (real UI, mock wallet)", () => {
  beforeAll(() => {
    (window as unknown as { ethereum: unknown }).ethereum = mockWallet;
    window.scrollTo = () => undefined;
    render(<Providers><Shell /></Providers>);
  });
  afterAll(cleanup);

  it("starts on the welcome screen and connects the owner wallet", async () => {
    expect(screen.getByText("Give your AI agent a budget it can’t break")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 700)); // wallet discovery settles
    click("Connect wallet");
    await screen.findByText("Set up your first agent", {}, SLOW);
  });

  it("rejects an incomplete agent form with a readable message", async () => {
    type("Agent wallet address", "0x123");
    type("Daily cap (tUSD8)", "100");
    type("Ask me above (tUSD8)", "10");
    click("Add agent");
    await screen.findByText(/full wallet address/i);
  });

  it("adds an agent on-chain and shows it", async () => {
    type("Agent wallet address", AGENT);
    type("Name (optional)", "Scout");
    click("Add agent");
    await screen.findByText("Scout is on a leash", {}, SLOW);
    expect(screen.getByText("Active")).toBeTruthy();
    const policy = await createPortio({ address: PORTIO, publicClient }).policyOf(OWNER, AGENT);
    expect(policy.dailyCap).toBe(100_000_000n);
    expect(policy.approveAbove).toBe(10_000_000n);
  });

  it("allows a payee and funds the agent from the Limits screen", async () => {
    click("Limits");
    await screen.findByText("Scout’s limits");
    fireEvent.change(screen.getByLabelText("Payee name"), { target: { value: "Atlas API" } });
    fireEvent.change(screen.getByLabelText("Payee wallet address"), { target: { value: ATLAS } });
    click("Add payee");
    await screen.findByRole("switch", { name: "Allow Atlas API" }, SLOW);

    type("Add funds (tUSD8)", "100");
    click(/^Fund$/);
    await screen.findByText("100 tUSD8", {}, SLOW);
  });

  it("shows what the agent does: approved, held for the owner, and blocked", async () => {
    const agent = createPortio({
      address: PORTIO,
      publicClient,
      walletClient: createWalletClient({ account: privateKeyToAccount(AGENT_KEY), chain, transport: http() }),
    });
    expect((await agent.pay(OWNER, ATLAS, 4_000_000n)).decision.status).toBe("Approved");
    expect((await agent.pay(OWNER, ATLAS, 48_000_000n)).decision.status).toBe("Held");
    expect((await agent.pay(OWNER, STRANGER, 9_000_000n)).decision.reason).toBe("NotAllowlisted");

    click("Home");
    await refreshNow();
    await screen.findByText("Waiting for you", {}, SLOW);
    await screen.findByText("Payment refused");
    expect(screen.getAllByText("Blocked").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/payee isn’t on the allowed list/i).length).toBeGreaterThanOrEqual(1);
  });

  it("the owner approves the held payment and the money moves", async () => {
    click(/^Approve$/);
    await waitFor(() => expect(screen.queryByText("Waiting for you")).toBeNull(), SLOW);
    const balance = await publicClient.readContract({ address: TOKEN, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [ATLAS] });
    expect(balance).toBe(52_000_000n);
  });

  it("lists every decision on the Activity screen and filters them", async () => {
    click("Activity");
    await screen.findByText("Every decision Portio made, with the transaction that proves it.");
    expect(screen.getAllByText("Approved").length).toBeGreaterThanOrEqual(2); // the 4 and the approved 48
    click(/^Blocked$/);
    expect(screen.getAllByText(/to 0x976E…0aa9/).length).toBe(1);
    expect(screen.queryByText(/to Atlas API/)).toBeNull();
  });

  it("stop all blocks the agent in one transaction", async () => {
    click("Limits");
    fireEvent.click(await screen.findByRole("button", { name: /^Stop all$/ }));
    await screen.findByText("All agents stopped", {}, SLOW);
    const agent = createPortio({
      address: PORTIO,
      publicClient,
      walletClient: createWalletClient({ account: privateKeyToAccount(AGENT_KEY), chain, transport: http() }),
    });
    expect((await agent.pay(OWNER, ATLAS, 1_000_000n)).decision.reason).toBe("Revoked");
  });
});
