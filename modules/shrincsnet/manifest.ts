import type { ModuleManifest } from "@/lib/modules/types"

export type ShrincsConfig = { recent: string; tripwire: string }

/** SHRINCSNET's post-quantum activity: the latest P2MR/HashCover spends on the network and the P-521 Tripwire. */
export const shrincsnet: ModuleManifest = {
  id: "shrincsnet",
  name: "SHRINCSNET",
  description: "Latest P2MR and HashCover transactions on SHRINCSNET, and whether the P-521 Tripwire has tripped.",
  ui: "shrincsnet",
  chains: ["shrincs"],
  permissions: ["ui:popups"], // explorer links open in a new window
  hosts: ["shrincsnet.com", "mempool.shrincsnet.com"],
  views: [{ id: "recent", slot: "page", title: "Latest P2MR txs", icon: "atom" }],
  config: {
    recent: "https://shrincsnet.com/api/p2mr/recent",
    tripwire: "https://mempool.shrincsnet.com/api/v1/p2mr/tripwire",
  } satisfies ShrincsConfig,
  enabled: true,
}
