import { vi } from "vitest";

/**
 * viem gives every RPC request an AbortSignal (its request timeout). In the jsdom test environment that
 * signal can come from a different implementation than the one Node's fetch/Request expect, and they reject it.
 * Setting the timeout to 0 makes viem send no signal at all. Test-only: the real app keeps viem's defaults.
 */
vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  const http: typeof actual.http = (url, config) => actual.http(url, { ...config, timeout: 0 });
  return { ...actual, http };
});
