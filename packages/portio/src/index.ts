export { portioAbi } from "./abi";
export { Portio, PortioError, createPortio, decodeError, formatTusd, latestPerId, parseTusd } from "./client";
export type { PortioConfig, WatchOptions } from "./client";
export { deriveAgents, deriveAllRevoked, derivePayees } from "./derive";
export * from "./types";

/** The Portio contract deployed on Aevum testnet (chain 44005). */
export const PORTIO_AEVUM = {
  address: "0xC6d270a36f6DcC8cB3a38DBb91673af9CB9B1d33",
  /** Deploy block: event scans start here. */
  deployBlock: 4376402n,
  deployTx: "0x7b024d2c0991287815f2fd8bee52b1089a0b7a11b17022263b10795d06ec942c",
} as const;
