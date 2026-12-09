import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPublicClient, createWalletClient, defineChain, http, type Address } from "viem";
import { createPortio } from "@portio/sdk";

// A visitor who hasn't connected a wallet sees this owner's agents (read-only).
// Its own owner (anvil #7) and agent (#8), so the other test file's "stop all" can't affect this one.
const OWNER = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955" as Address;
const holder = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_DEMO_OWNER = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955";
  return {} as Record<string, unknown>;
});
vi.mock("@/lib/snapshot.json", () => ({ default: holder }));

import { Providers } from "@/app/providers";
import { Shell } from "@/components/Shell";

const RPC = process.env.NEXT_PUBLIC_RPC_URL as string;
const PORTIO = process.env.NEXT_PUBLIC_PORTIO_ADDRESS as Address;
const chain = defineChain({ id: 44005, name: "Local Aevum", nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const publicClient = createPublicClient({ chain, transport: http() });
const AGENT = "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f" as Address;

describe("the app starts from the snapshot shipped with it", () => {
  const logCalls: string[] = [];

  beforeAll(async () => {
    const owner = createPortio({ address: PORTIO, publicClient, walletClient: createWalletClient({ account: OWNER, chain, transport: http() }), deployBlock: 0n });
    await owner.setPolicy(AGENT, 2_000_000n, 1_000_000n, BigInt(Math.floor(Date.now() / 1000) + 86400));

    // Build the snapshot exactly like scripts/snapshot.ts does, then hand it to the app.
    const scan = await owner.scanEvents({ fromBlock: 0n });
    const text = JSON.stringify({ version: 1, address: PORTIO, ...scan }, (_k, v: unknown) => (typeof v === "bigint" ? { __bigint: v.toString() } : v));
    Object.assign(holder, JSON.parse(text));

    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (typeof init?.body === "string" && init.body.includes("eth_getLogs")) logCalls.push(init.body);
      return realFetch(input, init);
    }) as typeof fetch;
    window.scrollTo = () => undefined;
    render(<Providers><Shell /></Providers>);
  });
  afterAll(cleanup);

  it("shows the owner's agent without reading the chain's history", async () => {
    await screen.findByText(/is on a leash/, {}, { timeout: 15_000 });
    expect(screen.getByText("Active")).toBeTruthy();
    expect(logCalls).toEqual([]); // nothing newer than the snapshot, so no eth_getLogs at all
  });

  it("is a read-only view and offers no editing without the owner's wallet", async () => {
    expect(screen.getByText(/Read-only view of/)).toBeTruthy();
  });
});

