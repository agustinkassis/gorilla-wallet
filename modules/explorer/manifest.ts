import { CHAINS, CHAIN_IDS } from "@/lib/chains"
import type { ModuleManifest } from "@/lib/modules/types"

/** A mempool.space-style block explorer on every chain, reading the chain's own mempool API (Settings → Networks). */
export const explorer: ModuleManifest = {
  id: "explorer",
  name: "Explorer",
  description: "Blocks, mempool, fees, transactions and addresses of the selected chain, from its mempool.space-compatible API.",
  ui: "explorer",
  chains: "all",
  permissions: ["ui:popups"],
  // every default explorer: a custom one (Settings → Networks) needs its host here
  hosts: [...new Set(CHAIN_IDS.flatMap((c) => CHAINS[c].mempool.map((u) => new URL(u).hostname)))],
  views: [{ id: "home", slot: "page", title: "Explorer", icon: "blocks" }],
  enabled: true,
}
