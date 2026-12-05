import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createPublicClient,
  createTestClient,
  getAddress,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Portio, createPortio, deriveAgents, deriveAllRevoked, derivePayees, formatTusd, latestPerId, parseTusd, type PortioError } from "../src";
import { portioAbi } from "../src/abi";
import { ANVIL_PORT } from "./global-setup";

// Anvil’s public development keys. They are only ever used on this throwaway local chain.
const KEYS = {
  owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  agent: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  stranger: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdb7ef7b",
  agent2: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
} as const;

const chain = defineChain({
  id: 31337,
  name: "Local Shanghai",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [`http://127.0.0.1:${ANVIL_PORT}`] } },
});

const owner = privateKeyToAccount(KEYS.owner);
const agent = privateKeyToAccount(KEYS.agent);
const agent2 = privateKeyToAccount(KEYS.agent2);
const stranger = privateKeyToAccount(KEYS.stranger);
const payee: Address = getAddress("0x00000000000000000000000000000000000beef1");
const nobody: Address = getAddress("0x00000000000000000000000000000000000dead1");

const publicClient = createPublicClient({ chain, transport: http() });
const walletFor = (account: ReturnType<typeof privateKeyToAccount>) =>
  createWalletClient({ account, chain, transport: http() });

const tokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function balanceOf(address) view returns (uint256)",
]);

const artifact = (path: string): { abi: Abi; bytecode: Hex } => {
  const json = JSON.parse(readFileSync(new URL(`../../../contracts/out/${path}`, import.meta.url), "utf8")) as {
    abi: Abi;
    bytecode: { object: Hex };
  };
  return { abi: json.abi, bytecode: json.bytecode.object };
};

const U = (n: string): bigint => parseTusd(n);

let token: Address;
let vault: Address;
let asOwner: Portio;
let asAgent: Portio;
let asAgent2: Portio;
let asStranger: Portio;
let startBlock: bigint;
let heldId: bigint;

const tokenBalance = (who: Address): Promise<bigint> =>
  publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [who] });

describe("Portio SDK against a local Shanghai chain", () => {
  beforeAll(async () => {
    const deployer = walletFor(owner);
    const mock = artifact("Portio.t.sol/MockUSD.json");
    const portio = artifact("Portio.sol/Portio.json");

    const tokenHash = await deployer.deployContract({ abi: mock.abi, bytecode: mock.bytecode });
    token = (await publicClient.waitForTransactionReceipt({ hash: tokenHash })).contractAddress as Address;

    const vaultHash = await deployer.deployContract({ abi: portio.abi, bytecode: portio.bytecode, args: [token] });
    const vaultReceipt = await publicClient.waitForTransactionReceipt({ hash: vaultHash });
    vault = vaultReceipt.contractAddress as Address;
    startBlock = vaultReceipt.blockNumber;

    const mintHash = await deployer.writeContract({
      address: token, abi: tokenAbi, functionName: "mint", args: [owner.address, U("1000")],
    });
    await publicClient.waitForTransactionReceipt({ hash: mintHash });

    const make = (account: ReturnType<typeof privateKeyToAccount>): Portio =>
      createPortio({ address: vault, publicClient, walletClient: walletFor(account), deployBlock: startBlock });
    asOwner = make(owner);
    asAgent = make(agent);
    asAgent2 = make(agent2);
    asStranger = make(stranger);
  });

  it("formats and parses tUSD8 amounts (6 decimals)", () => {
    expect(parseTusd("1.5")).toBe(1_500_000n);
    expect(formatTusd(2_250_000n)).toBe("2.25");
  });

  it("sets limits, allowlists a payee and funds the agent", async () => {
    const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
    await asOwner.setPolicy(agent.address, U("100"), U("10"), expiry);
    await asOwner.setPayee(agent.address, payee, true);
    await asOwner.fund(agent.address, U("200")); // also approves the token first

    const policy = await asOwner.policyOf(owner.address, agent.address);
    expect(policy).toMatchObject({ dailyCap: U("100"), approveAbove: U("10"), expiry, revoked: false });
    expect(await asOwner.balanceOf(owner.address, agent.address)).toBe(U("200"));
    expect(await asOwner.remainingToday(owner.address, agent.address)).toBe(U("100"));
    expect(await asOwner.isPayee(owner.address, agent.address, payee)).toBe(true);
    expect(await asOwner.isPayee(owner.address, agent.address, nobody)).toBe(false);
  });

  it("approves a small payment to an allowed payee and moves the money", async () => {
    const result = await asAgent.pay(owner.address, payee, U("4"));
    expect(result.decision).toMatchObject({ status: "Approved", reason: "None", amount: U("4"), to: payee });
    expect(result.decision.txHash).toBe(result.hash);
    expect(await tokenBalance(payee)).toBe(U("4"));
    expect(await asOwner.remainingToday(owner.address, agent.address)).toBe(U("96"));
    expect(await asOwner.balanceOf(owner.address, agent.address)).toBe(U("196"));
  });

  it("holds a large payment, then pays it only when the owner approves", async () => {
    const result = await asAgent.pay(owner.address, payee, U("48"));
    expect(result.decision).toMatchObject({ status: "Held", reason: "None" });
    heldId = result.decision.id;

    const held = await asOwner.held(heldId);
    expect(held).toMatchObject({ owner: owner.address, agent: agent.address, to: payee, amount: U("48"), open: true });
    expect(await tokenBalance(payee)).toBe(U("4")); // nothing moved yet
    expect(await asOwner.balanceOf(owner.address, agent.address)).toBe(U("148")); // reserved

    await asOwner.approveHeld(heldId);
    expect(await tokenBalance(payee)).toBe(U("52"));
    expect((await asOwner.held(heldId)).open).toBe(false);
    expect(await asOwner.remainingToday(owner.address, agent.address)).toBe(U("48"));
  });

  it("only the owner can decide a held payment, and a decided one can’t be decided again", async () => {
    await expect(asOwner.approveHeld(heldId)).rejects.toMatchObject({ errorName: "HeldNotOpen" });

    const open = (await asAgent.pay(owner.address, payee, U("20"))).decision; // held, still undecided
    expect(open.status).toBe("Held");
    await expect(asStranger.approveHeld(open.id)).rejects.toMatchObject({ errorName: "NotHeldOwner" });
    await expect(asStranger.rejectHeld(open.id)).rejects.toMatchObject({ errorName: "NotHeldOwner" });
    await asOwner.rejectHeld(open.id); // funds go back to the agent’s balance
    expect(await asOwner.balanceOf(owner.address, agent.address)).toBe(U("148"));
  });

  it("blocks a payment to an unknown wallet without reverting, and moves nothing", async () => {
    const before = await tokenBalance(nobody);
    const result = await asAgent.pay(owner.address, nobody, U("9"));
    expect(result.receipt.status).toBe("success"); // the refusal is a real transaction with a hash
    expect(result.decision).toMatchObject({ status: "Blocked", reason: "NotAllowlisted", to: nobody });
    expect(await tokenBalance(nobody)).toBe(before);
    expect(await asOwner.balanceOf(owner.address, agent.address)).toBe(U("148"));
  });

  it("blocks a payment that would pass the daily cap", async () => {
    await asOwner.setPolicy(agent2.address, U("5"), U("5"), BigInt(Math.floor(Date.now() / 1000) + 86400));
    await asOwner.setPayee(agent2.address, payee, true);
    await asOwner.fund(agent2.address, U("20"));

    expect((await asAgent2.pay(owner.address, payee, U("3"))).decision.status).toBe("Approved");
    const over = await asAgent2.pay(owner.address, payee, U("3"));
    expect(over.decision).toMatchObject({ status: "Blocked", reason: "CapExceeded" });
    expect(await asOwner.remainingToday(owner.address, agent2.address)).toBe(U("2"));
  });

  it("rejects bad limits with a readable error", async () => {
    const past = BigInt(Math.floor(Date.now() / 1000) - 60);
    const error = (await asOwner
      .setPolicy(agent.address, U("100"), U("10"), past)
      .catch((e: PortioError) => e)) as PortioError;
    expect(error.errorName).toBe("InvalidPolicy");
    expect(error.message).toContain("Invalid limits");
  });

  it("revoke blocks the agent, restore lets it pay again, and a held payment can’t be approved while revoked", async () => {
    const pending = (await asAgent.pay(owner.address, payee, U("12"))).decision; // held
    expect(pending.status).toBe("Held");

    await asOwner.revoke(agent.address);
    expect((await asAgent.pay(owner.address, payee, U("1"))).decision).toMatchObject({
      status: "Blocked",
      reason: "Revoked",
    });
    await expect(asOwner.approveHeld(pending.id)).rejects.toMatchObject({ errorName: "AgentRevoked" });
    await asOwner.rejectHeld(pending.id); // releasing the reserved funds still works while revoked
    expect(await asOwner.balanceOf(owner.address, agent.address)).toBe(U("148"));

    await asOwner.restore(agent.address);
    expect((await asAgent.pay(owner.address, payee, U("1"))).decision.status).toBe("Approved");
  });

  it("revokeAll stops every agent in one transaction", async () => {
    await asOwner.revokeAll();
    expect(await asOwner.allRevoked(owner.address)).toBe(true);
    expect((await asAgent.pay(owner.address, payee, U("1"))).decision.reason).toBe("Revoked");
    expect((await asAgent2.pay(owner.address, payee, U("1"))).decision.reason).toBe("Revoked");
    await asOwner.restoreAll();
    expect(await asOwner.allRevoked(owner.address)).toBe(false);
  });

  it("withdraw returns only the unreserved balance", async () => {
    const before = await tokenBalance(owner.address);
    const free = await asOwner.balanceOf(owner.address, agent2.address);
    await asOwner.withdraw(agent2.address, free);
    expect(await tokenBalance(owner.address)).toBe(before + free);
    await expect(asOwner.withdraw(agent2.address, 1n)).rejects.toMatchObject({ errorName: "InsufficientBalance" });
  });

  it("reads the full decision history in chain order, with filters", async () => {
    const all = await asOwner.getDecisions({ owner: owner.address });
    const inOrder = all.every((d, i) => {
      const prev = all[i - 1];
      return !prev || prev.blockNumber < d.blockNumber || (prev.blockNumber === d.blockNumber && prev.logIndex < d.logIndex);
    });
    expect(inOrder).toBe(true);

    const statuses = new Set(all.map((d) => d.status));
    expect(statuses).toEqual(new Set(["Approved", "Held", "Blocked", "Rejected"]));

    const onlyAgent2 = await asOwner.getDecisions({ agent: agent2.address });
    expect(onlyAgent2.length).toBeGreaterThan(0);
    expect(onlyAgent2.every((d) => d.agent.toLowerCase() === agent2.address.toLowerCase())).toBe(true);
  });

  it("latestPerId collapses a held payment and its later decision into one current state", async () => {
    const all = await asOwner.getDecisions({ owner: owner.address });
    const payments = latestPerId(all);
    expect(payments.length).toBe(Number(await asOwner.nextId())); // one entry per payment attempt
    expect(new Set(payments.map((d) => d.id)).size).toBe(payments.length);
    expect(payments.find((d) => d.id === heldId)?.status).toBe("Approved"); // was Held, then approved
    expect(all.filter((d) => d.id === heldId).map((d) => d.status)).toEqual(["Held", "Approved"]);
  });

  it("scans long block ranges in 1,000-block chunks", async () => {
    const { request } = await publicClient.simulateContract({
      address: token, abi: tokenAbi, functionName: "mint", args: [owner.address, 1n], account: owner,
    });
    // Mine well past 1,000 blocks so a single eth_getLogs over the whole range would be rejected on Aevum.
    await createTestClient({ chain, mode: "anvil", transport: http() }).mine({ blocks: 1200 });
    await walletFor(owner).writeContract(request);
    const head = await publicClient.getBlockNumber({ cacheTime: 0 });
    expect(head - startBlock).toBeGreaterThan(1000n);

    const all = await asOwner.getDecisions();
    expect(latestPerId(all).length).toBe(Number(await asOwner.nextId()));
  });

  it("scanEvents reads every event type in one pass and the derive helpers rebuild the dashboard state", async () => {
    const scan = await asOwner.scanEvents();
    expect(latestPerId(scan.decisions).length).toBe(Number(await asOwner.nextId()));

    const agents = deriveAgents(scan.policies, owner.address).map((a) => a.toLowerCase());
    expect(agents).toEqual([agent.address.toLowerCase(), agent2.address.toLowerCase()]);
    expect(deriveAgents(scan.policies, stranger.address)).toEqual([]);

    expect(derivePayees(scan.payees, owner.address, agent.address)).toEqual([{ payee, allowed: true }]);
    await asOwner.setPayee(agent.address, payee, false);
    const after = await asOwner.scanEvents();
    expect(derivePayees(after.payees, owner.address, agent.address)).toEqual([{ payee, allowed: false }]);
    await asOwner.setPayee(agent.address, payee, true);

    expect(deriveAllRevoked(scan.revokes, owner.address)).toBe(false); // revokeAll was restored earlier
    expect(scan.revokes.some((r) => r.agent === "0x0000000000000000000000000000000000000000")).toBe(true);
  });

  it("scanEvents can continue from a later block without repeating events", async () => {
    const first = await asOwner.scanEvents();
    const { decision } = await asAgent.pay(owner.address, payee, U("1"));
    const more = await asOwner.scanEvents({ fromBlock: first.toBlock + 1n });
    expect(more.decisions.map((d) => d.id)).toEqual([decision.id]);
  });

  it("watchDecisions reports a new decision shortly after it happens", async () => {
    const seen: bigint[] = [];
    const stop = asOwner.watchDecisions((found) => seen.push(...found.map((d) => d.id)), {
      owner: owner.address,
      pollMs: 100,
    });
    await new Promise((r) => setTimeout(r, 250));
    const { decision } = await asAgent.pay(owner.address, payee, U("1"));
    await new Promise((r) => setTimeout(r, 600));
    stop();
    expect(seen).toContain(decision.id);
  });

  it("uses the ABI the contract was built with", () => {
    const names = portioAbi.filter((i) => i.type === "function").map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(["pay", "approveHeld", "setPolicy", "revokeAll", "remainingToday"]));
  });
});
