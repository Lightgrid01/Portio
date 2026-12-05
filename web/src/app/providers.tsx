"use client";

import type { ReactNode } from "react";
import { StoreProvider } from "@/lib/store";
import { WalletProvider } from "@/lib/wallet";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <WalletProvider>
      <StoreProvider>{children}</StoreProvider>
    </WalletProvider>
  );
}
