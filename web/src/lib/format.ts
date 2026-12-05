import { formatTusd, parseTusd } from "@portio/sdk";

export const shortAddress = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;
export const shortHash = (hash: string): string => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

/** "12.5" rather than "12.500000". Amounts are tUSD8, which has 6 decimals. */
export function amount(value: bigint): string {
  const text = formatTusd(value);
  if (!text.includes(".")) return text;
  return text.replace(/0+$/, "").replace(/\.$/, "");
}

/** Parse what someone typed into an amount box. Returns null when it isn't a valid positive amount. */
export function parseAmountInput(text: string, options: { allowZero?: boolean } = {}): bigint | null {
  const trimmed = text.trim();
  if (!/^\d*\.?\d{0,6}$/.test(trimmed) || trimmed === "" || trimmed === ".") return null;
  const value = parseTusd(trimmed);
  return value > 0n || (options.allowZero === true && value === 0n) ? value : null;
}

export function timeAgo(timestampMs: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestampMs) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export function dateLabel(unixSeconds: bigint): string {
  return new Date(Number(unixSeconds) * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
