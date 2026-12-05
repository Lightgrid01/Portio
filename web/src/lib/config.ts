import { addressUrl, aevumTestnet, links, txUrl } from "@aevum-kit/aevum";
import { defineChain } from "viem";
import { PORTIO_AEVUM } from "@portio/sdk";
import type { Address } from "viem";

// Point the app at another RPC (for example `make fork`) with NEXT_PUBLIC_RPC_URL. The public Aevum RPC is the default.
const envRpc = process.env.NEXT_PUBLIC_RPC_URL;
export const chain = envRpc ? defineChain({ ...aevumTestnet, rpcUrls: { default: { http: [envRpc] } } }) : aevumTestnet;
/** Multicall3 only exists on the real Aevum network, so batching is off when a custom RPC is used. */
export const batchMulticall = envRpc === undefined;
export const faucetUrl = links.faucetWeb;
export const explorerTx = txUrl;
export const explorerAddress = addressUrl;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const isAddress = (value: string | undefined): value is Address => value !== undefined && ADDRESS.test(value);

// NEXT_PUBLIC_* values are inlined at build time, so each one has to be referenced by its full name.
const envPortio = process.env.NEXT_PUBLIC_PORTIO_ADDRESS;
const envBlock = process.env.NEXT_PUBLIC_PORTIO_DEPLOY_BLOCK;
const envDemoOwner = process.env.NEXT_PUBLIC_DEMO_OWNER;
const envNames = process.env.NEXT_PUBLIC_DEMO_NAMES;

export const portioAddress: Address = isAddress(envPortio) ? envPortio : PORTIO_AEVUM.address;
export const deployBlock: bigint = envBlock && /^\d+$/.test(envBlock) ? BigInt(envBlock) : PORTIO_AEVUM.deployBlock;

/** Whose agents visitors see before connecting a wallet. Read-only. */
export const demoOwner: Address | undefined = isAddress(envDemoOwner) ? envDemoOwner : undefined;

/** Optional display names for addresses, set at build time: `0xabc…:Scout,0xdef…:Atlas API`. */
export const knownNames: Record<string, string> = Object.fromEntries(
  (envNames ?? "")
    .split(",")
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const index = pair.indexOf(":");
      return [pair.slice(0, index).toLowerCase(), pair.slice(index + 1).trim()] as const;
    })
    .filter(([address, name]) => ADDRESS.test(address) && name.length > 0),
);
