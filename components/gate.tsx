"use client"

import { useState } from "react"
import { usePathname } from "next/navigation"
import { FlaskConicalIcon, HistoryIcon, KeyRoundIcon, Loader2Icon, LockIcon, NetworkIcon, ShieldAlertIcon, ZapIcon } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useNostr } from "@/components/nostr-provider"
import { AddWalletFlow } from "@/components/add-wallet"
import { Input } from "@/components/ui/input"
import { SnapshotPreview } from "@/components/snapshot-preview"
import { useWallet } from "@/components/wallet-provider"
import { api } from "@/lib/api"
import { CHAINS, FAMILIES } from "@/lib/wallet"
import { DEFAULT_KIND, KindPicker } from "@/components/p2mr-choice"
import { P2MR_SCHEMES, type P2mrScheme } from "@/lib/p2mr"

/** Shows the page only once logged in and authorized; otherwise a connect/error card. */
export function Gate({ children }: { children: React.ReactNode }) {
  const { pubkey, required, login, logout } = useNostr()
  const { error, retry, ready, wallets, selectWallet, wallet, account, chain } = useWallet()
  const pathname = usePathname()

  // Login state unknown (server render / hydration): pages render their own loading skeletons.
  if (pubkey === undefined || required === undefined) return children

  if ((required && !pubkey) || error)
    return (
      <div className="flex flex-1 items-center justify-center py-12">
        <Card className="w-full max-w-md text-center">
          <CardHeader className="items-center">
            <div className="mx-auto mb-2 flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-400/20 to-violet-500/20">
              {error ? <ShieldAlertIcon className="size-6 text-amber-600 dark:text-amber-400" /> : <KeyRoundIcon className="size-6 text-violet-600 dark:text-violet-400" />}
            </div>
            <CardTitle className="text-xl">{error ? "Access problem" : "Connect with Nostr"}</CardTitle>
            <CardDescription>
              {error ?? "Sign in with your NIP-07 browser extension to open Gorilla Wallet."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex justify-center gap-2">
            {error ? (
              <>
                <Button onClick={retry}>Retry</Button>
                {required && (
                  <Button variant="outline" onClick={logout}>
                    Switch account
                  </Button>
                )}
              </>
            ) : (
              <Button onClick={login} className="gap-2">
                <ZapIcon /> Connect Nostr
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    )

  // first run: no .env seed and no wallet yet
  if (ready && wallets.length === 0)
    return (
      <div className="flex flex-1 items-start justify-center py-6 sm:py-12">
        <Card className="w-full max-w-lg">
          <CardHeader>
            <CardTitle className="text-xl">Welcome to Gorilla Wallet 🦍</CardTitle>
            <CardDescription>Add your first wallet: create new recovery words, restore existing ones, or watch an xpub.</CardDescription>
          </CardHeader>
          <CardContent>
            <AddWalletFlow onDone={(w) => selectWallet(w.id)} />
          </CardContent>
        </Card>
      </div>
    )

  if (ready && wallet && !account) return <EnableNetwork />

  // not launched yet: every page is the countdown and the snapshot preview (Settings stays reachable)
  if (CHAINS[chain].soon && pathname !== "/settings") return <SnapshotPreview chain={chain} />

  return children
}

/** The selected wallet has no account on this network's family yet (created before testnets, or watch-only). */
function EnableNetwork() {
  const { wallet, chain, family } = useWallet()
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [p2mr, setP2mr] = useState<P2mrScheme>(DEFAULT_KIND)
  if (!wallet) return null
  const net = CHAINS[chain].label
  const shrincs = family === "shrincs"
  const derives = wallet.kind === "seed" || (shrincs && wallet.kind === "env")
  const enable = async () => {
    setBusy(true)
    try {
      await api("/api/wallets", { action: "unlock", id: wallet.id, password, family, p2mr })
      toast.success(`${wallet.name} is ready on ${FAMILIES[family].label}`)
    } catch (e) {
      toast.error("Couldn't enable the wallet", { description: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const action = (
    <>
      {wallet.needsPassword && (
        <Input type="password" placeholder="Wallet password" aria-label="Wallet password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && enable()} />
      )}
      <Button size={shrincs ? "lg" : "default"} onClick={enable} disabled={busy || (wallet.needsPassword && !password)} className="gap-2">
        {busy && <Loader2Icon className="animate-spin" />} {shrincs ? `Enable with ${P2MR_SCHEMES[p2mr].name}` : `Enable on ${FAMILIES[family].label}`}
      </Button>
    </>
  )

  if (shrincs && derives)
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center gap-6 py-4 sm:py-8">
        <div className="flex animate-rise flex-col items-center gap-2 text-center">
          <Badge variant="outline" className="gap-1.5">
            <NetworkIcon className={CHAINS[chain].text} /> New on {net}
          </Badge>
          <h2 className="font-heading text-2xl font-semibold text-balance sm:text-3xl">How should {wallet.name} be protected?</h2>
          <p className="max-w-2xl text-sm leading-relaxed text-balance text-muted-foreground">
            Pick which signatures guard your coins. SHRINCS resists quantum computers: it holds even if the signatures Bitcoin uses today are cracked.
          </p>
        </div>
        <KindPicker value={p2mr} onChange={setP2mr} />
        <Card>
          <CardContent className="grid gap-5 md:grid-cols-[1fr_18rem] md:items-center">
            <ul className="flex flex-col gap-2.5 text-xs leading-relaxed text-muted-foreground">
              <li className="flex gap-2.5">
                <LockIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
                <span>
                  <b className="font-medium text-foreground">This choice is permanent.</b> Your addresses depend on it. {p2mr !== "always" && "Use a new address for each payment, and keep the account key private."}
                </span>
              </li>
              <li className="flex gap-2.5">
                <HistoryIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
                <span>
                  <b className="font-medium text-foreground">Restoring a wallet?</b> Pick the kind it had, or its coins won&apos;t show. Wallets set up before version 0.6 pick again: the network restarted with new rules.
                </span>
              </li>
              <li className="flex gap-2.5">
                <FlaskConicalIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
                <span>
                  <b className="font-medium text-foreground">Still a draft.</b> Hashstone, P2MR and SHRINCS can change, and {net} is a test network.
                </span>
              </li>
            </ul>
            <div className="flex flex-col gap-2">{action}</div>
          </CardContent>
        </Card>
      </div>
    )

  return (
    <div className="flex flex-1 items-center justify-center py-12">
      <Card className="w-full max-w-md text-center">
        <CardHeader className="items-center">
          <div className="mx-auto mb-2 flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-400/20 to-violet-500/20">
            <NetworkIcon className={`size-6 ${CHAINS[chain].text}`} />
          </div>
          <CardTitle className="text-xl">
            {wallet.name} isn&apos;t on {net} yet
          </CardTitle>
          <CardDescription>
            {wallet.kind === "watch"
              ? `A watch-only wallet tracks one key. To watch ${net}, add its tpub / vpub as another watch-only wallet, or switch network.`
              : `${FAMILIES[family].label} uses its own account (m/84'/${family === "main" ? 0 : 1}'/0'), derived from this wallet's recovery words.`}
          </CardDescription>
        </CardHeader>
        {derives && <CardContent className="flex flex-col gap-3">{action}</CardContent>}
      </Card>
    </div>
  )
}
