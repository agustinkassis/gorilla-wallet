import type { ModuleManifest } from "@/lib/modules/types"

export type ShrincsConfig = { recent: string }

/** SHRINCSNET's post-quantum activity: the latest P2MR and Hashstone spends on the network. */
export const shrincsnet: ModuleManifest = {
  id: "shrincsnet",
  name: "SHRINCSNET",
  description: "Latest P2MR and Hashstone transactions on SHRINCSNET.",
  ui: "shrincsnet",
  chains: ["shrincs"],
  permissions: ["ui:popups"], // explorer links open in a new window
  hosts: ["shrincsnet.com"],
  views: [{ id: "recent", slot: "page", title: "Latest P2MR txs", icon: "atom" }],
  config: {
    recent: "https://shrincsnet.com/api/p2mr/recent",
  } satisfies ShrincsConfig,
  enabled: true,
}
