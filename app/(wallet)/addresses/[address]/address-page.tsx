"use client"

import Link from "next/link"
import { Fragment, useEffect, useMemo, useState } from "react"
import { ArrowLeftIcon, ChevronRightIcon, CopyIcon, ExternalLinkIcon, HistoryIcon, InfoIcon, KeyRoundIcon, NetworkIcon, RouteIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react"
import { bytesToHex } from "@noble/hashes/utils.js"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { LabelEditor } from "@/components/label-editor"
import { copy, shorten } from "@/components/site-header"
import { UnitLabel, useUnit } from "@/components/units"
import { useWallet } from "@/components/wallet-provider"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Comb, Explain, LEAF_FILL, LEAF_LABEL, Legend, MerkleCard, Mini, Reveal, SCHEME_COPY, SizeBar, TONES, TabBar, TechnicalSwitch, eq, fmt, shrincsParts, type LeafSide, type LeafState, type Part, type Tone } from "@/components/p2mr-ui"
import { LeafDetail, StackRun } from "@/components/p2mr-script"
import { api } from "@/lib/api"
import { P2MR_SCHEMES, SHRINCS_STATEFUL, SHRINCS_STRUCTURE, p2mrAt, p2mrWitnessParts, p2mrWitnessSize, shrincsCounterOf, type P2mrKeys, type P2mrMode, type P2mrScheme, type P2mrTree } from "@/lib/p2mr"
import { signatureParts } from "@/lib/shrincs"
import { parseTxHex } from "@/lib/tx"
import { cn } from "@/lib/utils"
import { CHAINS, formatAmount, type AddressInfo, type Chain, type Snapshot } from "@/lib/wallet"

/** SHRINCSNET runs HashCover (leaf 0xc0 with OP_CHECKSHRINCS) from this height; P2MR itself from height 1 */
const HASHCOVER_HEIGHT = 1850
/** a P2WPKH input's witness today (72-byte signature worst case), for scale */
const P2WPKH_WITNESS = 109



// ---------------------------------------------------------------------------------------------------------------
// What each wallet type puts in its two leaves


/** A spend path's witness: signature (with its parts), the revealed leaf script, the control block */
function witnessParts(scheme: P2mrScheme, mode: P2mrMode, counter: number): Part[] {
  const w = p2mrWitnessParts(scheme, mode, counter)
  const stateless = mode === "stateless" || counter >= SHRINCS_STATEFUL
  const sig: Part[] =
    mode === "ecc"
      ? [{ label: scheme === "tapscript" ? "Schnorr signature" : "P-521 signature", size: w.sig, tone: "ecc" }]
      : [
          ...(scheme === "waystone" ? [{ label: "P-521 signature", size: 132, tone: "ecc" as Tone, note: "e = P521(m)" }] : []),
          { label: stateless ? "SHRINCS stateless" : `SHRINCS #${counter}`, size: w.shrincs, tone: stateless ? "sl" : "sf", note: scheme === "waystone" ? "SHRINCS(m ‖ e)" : undefined },
          ...(scheme === "tapscript" ? [] : [{ label: "hash type", size: 1, tone: "type" as Tone, note: "mandatory in 0xc2; 0x01, SIGHASH_ALL" }]),
        ]
  return [...sig, { label: "leaf script", size: w.script, tone: "op", note: "the one leaf revealed" }, { label: "control block", size: w.control, tone: "hash", note: "leaf version + the other leaf's hash" }]
}

// ---------------------------------------------------------------------------------------------------------------
// Page

export function AddressPage({ address }: { address: string }) {
  const { ready, chain, snapshots, account } = useWallet()
  const s = snapshots[chain]
  if (!ready || !s) return <Skeleton className="h-[640px] w-full rounded-xl" />
  const info = s.addresses.find((a) => a.address === address)
  if (!info)
    return (
      <Card className="mx-auto w-full max-w-md text-center">
        <CardHeader>
          <CardTitle>Not one of your addresses</CardTitle>
          <CardDescription className="break-all">
            {address} isn&apos;t among this wallet&apos;s {CHAINS[chain].label} addresses.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link href="/receive">
              <ArrowLeftIcon /> Back to addresses
            </Link>
          </Button>
        </CardContent>
      </Card>
    )
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2 self-start text-muted-foreground">
        <Link href="/receive">
          <ArrowLeftIcon /> Addresses
        </Link>
      </Button>
      {account?.p2mr ? (
        <P2mrAddress info={info} s={s} chain={chain} keys={account.p2mr} xpub={account.xpub} path={account.path} shrincsUsed={account.shrincsUsed ?? 0} />
      ) : (
        <Hero info={info} s={s} chain={chain} path={account?.path} />
      )}
    </div>
  )
}

function Hero({ info, s, chain, path, scheme, children }: { info: AddressInfo; s: Snapshot; chain: Chain; path?: string; scheme?: P2mrScheme; children?: React.ReactNode }) {
  const unit = useUnit()
  const utxos = s.utxos.filter((u) => u.address === info.address)
  return (
    <Card className="relative overflow-hidden">
      <div className={cn("pointer-events-none absolute -top-20 -right-20 size-64 rounded-full opacity-20 blur-3xl", CHAINS[chain].bg)} />
      <CardHeader>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{info.change ? "Change" : "Receive"}</Badge>
          {path && <span className="font-mono text-xs">{`${path}/${info.change}/${info.index}`}</span>}
          {info.used ? <Badge variant="secondary">Used</Badge> : <Badge variant="outline" className="text-muted-foreground">Unused</Badge>}
          {scheme && <Badge className="bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">{SCHEME_COPY[scheme].name} · P2MR</Badge>}
        </CardDescription>
        <CardTitle className="pt-1 font-mono text-sm leading-relaxed font-medium break-all sm:text-base">{info.address}</CardTitle>
        <CardAction className="flex gap-1">
          <Button variant="ghost" size="icon" aria-label="Copy address" onClick={() => copy(info.address, "Address copied")}>
            <CopyIcon />
          </Button>
          <Button asChild variant="ghost" size="icon" aria-label="Open in explorer">
            <a href={`${s.explorer}/address/${info.address}`} target="_blank" rel="noreferrer">
              <ExternalLinkIcon />
            </a>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-[auto_auto_1fr] sm:items-end sm:gap-8">
        <Stat label="Balance">
          <span className="font-mono text-2xl font-semibold tabular-nums">{formatAmount(info.confirmed, unit)}</span> <UnitLabel chain={chain} className={cn("text-sm", CHAINS[chain].text)} />
          {info.unconfirmed !== 0 && <span className="ml-2 font-mono text-xs text-muted-foreground">{info.unconfirmed > 0 ? "+" : ""}{formatAmount(info.unconfirmed, unit)} pending</span>}
        </Stat>
        <Stat label="Coins">
          <span className="font-mono text-2xl font-semibold tabular-nums">{utxos.length}</span>
        </Stat>
        <div className="min-w-0 sm:justify-self-end">
          <LabelEditor chain={chain} type="addr" target={info.address} value={info.label} />
        </div>
        {children}
      </CardContent>
    </Card>
  )
}

const Stat = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</div>
    <div className="mt-1">{children}</div>
  </div>
)

function P2mrAddress({ info, s, chain, keys, xpub, path, shrincsUsed }: { info: AddressInfo; s: Snapshot; chain: Chain; keys: P2mrKeys; xpub: string; path: string; shrincsUsed: number }) {
  const tree = useMemo(() => p2mrAt(keys, xpub, info.change, info.index), [keys, xpub, info.change, info.index])
  const activity = useActivity(chain, s, tree, keys.shrincs)
  const onChainMax = activity ? Math.max(-1, ...activity.counters.keys()) : -1
  const next = Math.max(shrincsUsed, onChainMax + 1)
  const [mode, setMode] = useState<P2mrMode>("stateful")
  const [tab, setTab] = useState("tree")
  const scheme = keys.scheme
  const side: LeafSide = mode === "ecc" ? "ecc" : "pqc"
  const onSide = (l: LeafSide) => setMode(l === "ecc" ? "ecc" : mode === "ecc" ? "stateful" : mode)
  return (
    <>
      <Hero info={info} s={s} chain={chain} path={path} scheme={scheme}>
        <p className="text-sm text-muted-foreground sm:col-span-3">{SCHEME_COPY[scheme].tagline}</p>
      </Hero>
      <StatusTiles scheme={scheme} s={s} info={info} activity={activity} />
      <Tabs value={tab} onValueChange={setTab} className="gap-6">
        <TabBar
          tabs={[
            { value: "tree", label: "Merkle tree", icon: NetworkIcon },
            { value: "paths", label: "Spend paths", icon: RouteIcon },
            { value: "budget", label: "SHRINCS budget", icon: KeyRoundIcon, count: `${Math.max(0, SHRINCS_STATEFUL - next)}/${SHRINCS_STATEFUL}` },
            { value: "activity", label: "Activity", icon: HistoryIcon, count: activity ? activity.received.size + activity.spends.length : undefined },
          ]}
        >
          <TechnicalSwitch />
        </TabBar>
        <TabsContent value="tree">
          <MerkleCard scheme={scheme} tree={tree} address={info.address} side={side} onSide={onSide}>
            <LeafDetail scheme={scheme} tree={tree} side={side} revealed={activity ? (activity.spends.find((x) => x.side === side)?.txid ?? null) : undefined} />
          </MerkleCard>
        </TabsContent>
        <TabsContent value="paths">
          <PathsCard scheme={scheme} tree={tree} mode={mode} onMode={setMode} next={next} />
        </TabsContent>
        <TabsContent value="budget">
          <BudgetCard activity={activity} next={next} reservedUpTo={shrincsUsed} />
        </TabsContent>
        <TabsContent value="activity">
          <ActivityCard s={s} chain={chain} activity={activity} />
        </TabsContent>
      </Tabs>
    </>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// On-chain: every wallet tx's witnesses, for this address's spends and the wallet's SHRINCS counters

type Spend = { txid: string; side: LeafSide; counter: number | null; sig: number; witness: number }
type Activity = {
  /** txid → sats this address received in it */
  received: Map<string, number>
  spends: Spend[]
  /** stateful counter → where the wallet used it (mine: spent from this address) */
  counters: Map<number, { txid: string; mine: boolean }>
  stateless: { txid: string; mine: boolean }[]
  /** the chain couldn't be read: everything above is empty */
  error?: string
}
const itemBytes = (n: number) => (n < 0xfd ? 1 : 3) + n

function useActivity(chain: Chain, s: Snapshot, tree: P2mrTree, shrincs: string): Activity | undefined {
  const ids = [...new Set(s.txs.map((t) => t.txid))].join(",")
  const [state, setState] = useState<{ ids: string; data: Activity } | null>(null)
  useEffect(() => {
    if (!ids) return
    let off = false
    // ponytail: refetches every wallet tx (SQLite-cached) when the list changes; per-address tx index if wallets grow large
    ;(async () => {
      const list = ids.split(",")
      const hex: Record<string, string> = {}
      for (let i = 0; i < list.length; i += 200) Object.assign(hex, await api<Record<string, string>>("/api/rawtx", { chain, txids: list.slice(i, i + 200) }))
      const data: Activity = { received: new Map(), spends: [], counters: new Map(), stateless: [] }
      for (const [txid, raw] of Object.entries(hex)) {
        const tx = parseTxHex(raw)
        for (let o = 0; o < tx.outputsLength; o++) {
          const out = tx.getOutput(o)
          if (out.script && eq(out.script, tree.script)) data.received.set(txid, (data.received.get(txid) ?? 0) + Number(out.amount ?? 0n))
        }
        for (let i = 0; i < tx.inputsLength; i++) {
          const w = tx.getInput(i).finalScriptWitness
          if (w?.length !== 3) continue
          const side: LeafSide | null = eq(w[1], tree.ecc.script) && eq(w[2], tree.ecc.control) ? "ecc" : eq(w[1], tree.pqc.script) && eq(w[2], tree.pqc.control) ? "pqc" : null
          const counter = bytesToHex(w[1]).includes(shrincs) ? shrincsCounterOf(w[0], w[1]) : undefined
          if (counter === null) data.stateless.push({ txid, mine: side === "pqc" })
          else if (counter !== undefined) data.counters.set(counter, { txid, mine: side === "pqc" })
          if (side) data.spends.push({ txid, side, counter: counter ?? null, sig: w[0].length, witness: 1 + w.reduce((n, item) => n + itemBytes(item.length), 0) })
        }
      }
      if (!off) setState({ ids, data })
    })().catch((e: Error) => !off && setState({ ids, data: { received: new Map(), spends: [], counters: new Map(), stateless: [], error: e.message } }))
    return () => {
      off = true
    }
  }, [ids, chain, tree, shrincs])
  if (!ids) return { received: new Map(), spends: [], counters: new Map(), stateless: [] }
  return state?.ids === ids ? state.data : undefined
}

// ---------------------------------------------------------------------------------------------------------------
// The Merkle tree with its real data: leaf preimages and hashes, the sorted TapBranch, the output; the picked
// leaf's proof path, recomputed here



// ---------------------------------------------------------------------------------------------------------------
// The leaves: what each holds; the picked leaf's bytes below

// ---------------------------------------------------------------------------------------------------------------
// Status: what is public about this address, and the network rules it depends on

function StatusTiles({ scheme, s, info, activity }: { scheme: P2mrScheme; s: Snapshot; info: AddressInfo; activity?: Activity }) {
  const c = SCHEME_COPY[scheme]
  const eccSpend = activity?.spends.find((x) => x.side === "ecc")
  const pqcSpend = activity?.spends.find((x) => x.side === "pqc")
  const shrincsPublic = !!activity && (activity.counters.size > 0 || activity.stateless.length > 0)
  const funded = info.confirmed + info.unconfirmed > 0
  const ecc = P2MR_SCHEMES[scheme].ecc
  /** ok: true safe, false act on it, null a rule to know about */
  const rows: { ok: boolean | null; title: string; state: string; detail: React.ReactNode }[] = [
    {
      ok: !eccSpend ? true : funded ? false : null,
      title: `${ecc} key`,
      state: !activity ? "Checking…" : !eccSpend ? "Hidden" : funded ? "Revealed: move these coins" : "Revealed",
      detail: eccSpend ? (
        <>
          Revealed in <TxLink s={s} txid={eccSpend.txid} />.{funded ? " Coins here now could be stolen by a quantum computer through the ECC leaf: spend them with a post-quantum path." : " Don't receive here again."}
        </>
      ) : (
        "Only its hash is on chain, inside the root. It becomes public the first time this address spends through its ECC leaf."
      ),
    },
    {
      ok: true,
      title: scheme === "waystone" ? "Hybrid leaf" : c.pqc.title,
      state: !activity ? "Checking…" : pqcSpend ? "Revealed, and safe" : shrincsPublic ? "Key public, and safe" : "Hidden",
      detail: pqcSpend ? (
        <>
          Revealed in <TxLink s={s} txid={pqcSpend.txid} />. Safe to reveal: SHRINCS is hash-based, so its public key gives a quantum computer nothing to work with.
        </>
      ) : shrincsPublic ? (
        "The wallet's SHRINCS key is public from other spends. That's fine: it's hash-based."
      ) : (
        "No spend has used SHRINCS yet. Revealing it is safe either way: it's hash-based."
      ),
    },
    scheme === "tapscript"
      ? { ok: s.height >= HASHCOVER_HEIGHT, title: "HashCover rules", state: s.height >= HASHCOVER_HEIGHT ? "Active" : "Not active yet", detail: `OP_CHECKSHRINCS is enforced since block ${fmt(HASHCOVER_HEIGHT)}; the tip is ${fmt(s.height)}.` }
      : { ok: null, title: "No Tripwire in Waystone", state: "SHRINCSNET's still guards 0xc4", detail: "Waystone has none. On SHRINCSNET only this wallet's P-521-only path (its 0xc4 leaf) would stop working if the network's Tripwire is spent; the hybrid leaf (0xc2) never would." },
  ]
  return (
    <ul className="grid gap-3 md:grid-cols-3">
      {rows.map((r) => (
        <li key={r.title} className="flex gap-3 rounded-xl border bg-card p-3 shadow-glass">
          <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", r.ok === null ? "bg-sky-500/15 text-sky-600 dark:text-sky-400" : r.ok ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-amber-500/15 text-amber-600 dark:text-amber-400")}>
            {r.ok === null ? <InfoIcon className="size-4" /> : r.ok ? <ShieldCheckIcon className="size-4" /> : <ShieldAlertIcon className="size-4" />}
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <div className="text-xs text-muted-foreground">{r.title}</div>
            <div className="text-sm font-medium">{r.state}</div>
            <Explain label="Details">{r.detail}</Explain>
          </div>
        </li>
      ))}
    </ul>
  )
}

const TxLink = ({ txid }: { s?: Snapshot; txid: string }) => (
  <Link href={`/transactions/${txid}`} className="font-mono text-xs text-foreground underline-offset-2 hover:underline" title="Unlock path and signatures">
    {shorten(txid, 6)}
  </Link>
)

// ---------------------------------------------------------------------------------------------------------------
// Spend paths: what each one puts in the witness, and how it is signed and checked

const MODES: P2mrMode[] = ["stateful", "stateless", "ecc"]

function modeCopy(scheme: P2mrScheme, mode: P2mrMode, next: number) {
  const hybrid = scheme === "waystone"
  if (mode === "stateful")
    return { title: hybrid ? "Hybrid · stateful" : "SHRINCS · stateful", sub: next < SHRINCS_STATEFUL ? `next counter #${next} of ${SHRINCS_STATEFUL}` : "counters used up: signs statelessly", pq: true }
  if (mode === "stateless") return { title: hybrid ? "Hybrid · stateless" : "SHRINCS · stateless", sub: "no counter, as many times as needed", pq: true }
  return { title: `${P2MR_SCHEMES[scheme].ecc} alone`, sub: { tapscript: "cheapest, not post-quantum", waystone: "cheap, not post-quantum, SHRINCSNET's 0xc4 leaf" }[scheme], pq: false }
}

function PathsCard({ scheme, tree, mode, onMode, next }: { scheme: P2mrScheme; tree: P2mrTree; mode: P2mrMode; onMode: (m: P2mrMode) => void; next: number }) {
  const sizes = MODES.map((m) => p2mrWitnessSize(scheme, m, next))
  const max = Math.max(...sizes)
  const parts = witnessParts(scheme, mode, next)
  const total = p2mrWitnessSize(scheme, mode, next)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Spend paths</CardTitle>
        <CardDescription>Three ways to sign for coins at this address: pick one. Bigger witnesses cost more fee.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div role="radiogroup" aria-label="Spend path" className="grid gap-3 sm:grid-cols-3">
          {MODES.map((m, i) => {
            const c = modeCopy(scheme, m, next)
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => onMode(m)}
                className={cn(
                  "flex flex-col gap-3 rounded-xl border p-4 text-left transition-all hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  mode === m && "border-primary/60 bg-primary/5 ring-1 ring-primary/40",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium">{c.title}</div>
                    <div className="text-xs text-muted-foreground">{c.sub}</div>
                  </div>
                  {c.pq ? <ShieldCheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> : <ShieldAlertIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />}
                </div>
                <div>
                  <div className="font-mono text-lg font-semibold tabular-nums">
                    {fmt(sizes[i])} <span className="text-xs font-normal text-muted-foreground">B witness · {fmt(Math.ceil(sizes[i] / 4))} vB</span>
                  </div>
                  <div className="mt-2 h-1.5 w-full rounded-full bg-muted">
                    <div className={cn("h-full rounded-full", c.pq ? "bg-emerald-500" : "bg-amber-500")} style={{ width: `${Math.max(2, (sizes[i] / max) * 100)}%` }} />
                  </div>
                </div>
              </button>
            )
          })}
        </div>
        <Explain label="How big is that?" className="-mt-3">
          A P2WPKH input today carries about {P2WPKH_WITNESS} B of witness. Witness bytes cost a quarter of other bytes (1 vB per 4 B), which is what keeps post-quantum signatures affordable.
        </Explain>

        <Circuit scheme={scheme} tree={tree} mode={mode} next={next} />

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-sm font-medium">What goes in the witness</div>
            <div className="font-mono text-xs text-muted-foreground">{fmt(total)} B with length prefixes</div>
          </div>
          <SizeBar parts={parts} className="h-4" />
          <Legend parts={parts} compact />
        </div>

        <Reveal title="Run the leaf script" hint="what a node does with the witness">
          <StackRun
            script={(mode === "ecc" ? tree.ecc : tree.pqc).script}
            version={(mode === "ecc" ? tree.ecc : tree.pqc).version}
            sig={mode === "ecc" ? `${P2MR_SCHEMES[scheme].ecc} signature` : scheme === "waystone" ? "P-521 ‖ SHRINCS signature" : "SHRINCS signature"}
          />
        </Reveal>
      </CardContent>
    </Card>
  )
}

function Circuit({ scheme, tree, mode, next }: { scheme: P2mrScheme; tree: P2mrTree; mode: P2mrMode; next: number }) {
  const leaf = mode === "ecc" ? tree.ecc : tree.pqc
  const w = p2mrWitnessParts(scheme, mode, next)
  const stateless = mode === "stateless" || next >= SHRINCS_STATEFUL
  const ctx = scheme === "tapscript" ? 'context "bitcoin/tapscript"' : "empty context"
  const steps: { title: string; detail: string; tone: Tone }[] = [
    {
      title: "Message",
      detail: `BIP 341 sighash of the tx, bound to this leaf: key_version 0x${leaf.keyVersion.toString(16).padStart(2, "0")}, ${leaf.hashType ? "SIGHASH_ALL" : "SIGHASH_DEFAULT"}.`,
      tone: "type",
    },
    ...(mode === "ecc"
      ? [{ title: scheme === "tapscript" ? "Schnorr secp256k1" : "Schnorr P-521", detail: `This address's ${P2MR_SCHEMES[scheme].ecc} key signs the message: ${w.sig} B.`, tone: "ecc" as Tone }]
      : [
          ...(scheme === "waystone" ? [{ title: "P-521 first", detail: "This address's P-521 key signs the message: e, 132 B.", tone: "ecc" as Tone }] : []),
          {
            title: stateless ? "SHRINCS stateless" : `SHRINCS #${next}`,
            detail: `${scheme === "waystone" ? "Signs m ‖ e" : "Signs the message"}, ${ctx}. ${stateless ? "A FORS key certified by a 5-layer hypertree: no state to keep." : `One-time key #${next} and its path of ${signatureParts(SHRINCS_STRUCTURE, next).depth} hash${signatureParts(SHRINCS_STRUCTURE, next).depth > 1 ? "es" : ""} to sf_root.`} ${fmt(w.shrincs)} B.`,
            tone: (stateless ? "sl" : "sf") as Tone,
          },
        ]),
    { title: "Witness", detail: `[signature, leaf script, control block]: ${fmt(p2mrWitnessSize(scheme, mode, next))} B.`, tone: "op" },
    {
      title: "Node checks",
      detail: `Hashes the leaf (version 0x${leaf.version.toString(16)}) with the sibling hash up to OP_2's root, then runs the script: ${
        mode === "ecc"
          ? `OP_CHECKSIG verifies ${P2MR_SCHEMES[scheme].ecc}${{ tapscript: "", waystone: " (SHRINCSNET's 0xc4 leaf, refused there once its Tripwire trips; Waystone has no Tripwire)" }[scheme]}.`
          : scheme === "tapscript"
            ? "OP_CHECKSHRINCS verifies SHRINCS."
            : "OP_CHECKSIG sees key type 0x03 and verifies both, P-521 and SHRINCS over m ‖ e."
      }`,
      tone: "hash",
    },
  ]
  return (
    <div className="flex flex-col gap-3">
      <div className="text-sm font-medium">How it is signed and checked</div>
      <ol className="flex flex-col gap-2 md:flex-row md:items-stretch">
        {steps.map((step, i) => (
          <Fragment key={step.title}>
            {i > 0 && <ChevronRightIcon className="mx-auto size-4 shrink-0 rotate-90 self-center text-muted-foreground md:mx-0 md:rotate-0" aria-hidden />}
            <li className="flex-1 rounded-xl border bg-muted/30 p-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <span className={cn("flex size-5 items-center justify-center rounded-full font-mono text-[10px] text-white", TONES[step.tone].bar)}>{i + 1}</span>
                {step.title}
              </div>
              <p className="mt-1 text-xs leading-snug text-muted-foreground">{step.detail}</p>
            </li>
          </Fragment>
        ))}
      </ol>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// SHRINCS budget: the wallet's 65 stateful one-time keys, as the unbalanced FXMSS tree they hang from


function BudgetCard({ activity, next, reservedUpTo }: { activity?: Activity; next: number; reservedUpTo: number }) {
  const [picked, setPicked] = useState<number | null>(null)
  const selected = picked ?? Math.min(next, SHRINCS_STATEFUL - 1)
  const state = (c: number): LeafState => {
    const used = activity?.counters.get(c)
    if (used) return used.mine ? "mine" : "chain"
    if (c < Math.max(next, reservedUpTo)) return "reserved"
    return c === next ? "next" : "free"
  }
  const left = Math.max(0, SHRINCS_STATEFUL - next)
  const usedHere = activity ? [...activity.counters.values()].filter((u) => u.mine).length + activity.stateless.filter((u) => u.mine).length : 0
  const statefulParts = shrincsParts(selected)
  const statelessParts = shrincsParts(null)
  const statelessTotal = statelessParts.reduce((n, p) => n + p.size, 0)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRoundIcon className="size-4 text-fuchsia-500" /> SHRINCS signature budget
        </CardTitle>
        <CardDescription>One SHRINCS key per wallet, shared by every address: {SHRINCS_STATEFUL} one-time keys, then stateless signatures without limit.</CardDescription>
        <CardAction className="text-right">
          <div className="font-mono text-2xl font-semibold tabular-nums">
            {left}
            <span className="text-sm font-normal text-muted-foreground">/{SHRINCS_STATEFUL}</span>
          </div>
          <div className="text-xs text-muted-foreground">stateful left</div>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <Mini label="Stateful used" value={activity ? fmt(activity.counters.size) : "…"} />
          <Mini label="Stateless used" value={activity ? fmt(activity.stateless.length) : "…"} />
          <Mini label="From this address" value={activity ? fmt(usedHere) : "…"} />
          <Mini label="Next signature" value={next < SHRINCS_STATEFUL ? `${fmt(signatureParts(SHRINCS_STRUCTURE, next).parts.reduce((n, [, s]) => n + s, 0))} B` : `${fmt(statelessTotal)} B`} />
        </div>

        <div className="rounded-xl border bg-muted/30 p-3">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
            <span>Unbalanced FXMSS tree: key #n hangs at depth n + 1, so its proof grows by 16 B per signature.</span>
            <span className="font-mono">sf_root</span>
          </div>
          <div className="overflow-x-auto">
            <Comb state={state} selected={selected} onSelect={setPicked} />
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {(["mine", "chain", "reserved", "next", "free"] as const).map((k) => (
              <li key={k} className="flex items-center gap-1.5">
                <svg className="size-3" viewBox="0 0 12 12" aria-hidden>
                  <rect x="1" y="1" width="10" height="10" rx="2" className={LEAF_FILL[k]} strokeWidth="1.5" />
                </svg>
                {LEAF_LABEL[k]}
              </li>
            ))}
            <li className="flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-amber-500" /> auth path of the picked key
            </li>
          </ul>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="font-medium">
              Key #{selected} <span className="font-normal text-muted-foreground">· {LEAF_LABEL[state(selected)]}</span>
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              {fmt(statefulParts.reduce((n, p) => n + p.size, 0))} B vs stateless {fmt(statelessTotal)} B
            </span>
          </div>
          <div className="grid grid-cols-[4.5rem_1fr] items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
            <span>Stateful #{selected}</span>
            <SizeBar parts={statefulParts} total={statelessTotal} className="h-4" />
            <span>Stateless</span>
            <SizeBar parts={statelessParts} className="h-4" />
          </div>
        </div>
        <Reveal title="What's inside each signature" hint="the fields, byte by byte">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <div className="mb-1 text-xs font-medium text-muted-foreground">Stateful #{selected}</div>
              <Legend parts={statefulParts} />
            </div>
            <div>
              <div className="mb-1 text-xs font-medium text-muted-foreground">Stateless</div>
              <Legend parts={statelessParts} />
            </div>
          </div>
        </Reveal>
        <Explain label="Why one-time keys?">
          A one-time signature reveals part of its secret key, chosen by the message: one signature shows too little to forge, two from the same key show enough. Stateful keys are small because of that trade; the wallet
          reserves each counter in its database before signing so none is ever used twice. Stateless signatures need no counter, and cost about ten times the bytes.
        </Explain>
        {activity?.counters.get(selected) && (
          <p className="text-xs text-muted-foreground">
            Key #{selected} signed in{" "}
            <span className="font-mono">{shorten(activity.counters.get(selected)!.txid, 6)}</span>. Using it again would leak enough of it to forge signatures: the wallet reserves each counter in its database before signing.
          </p>
        )}
      </CardContent>
    </Card>
  )
}



// ---------------------------------------------------------------------------------------------------------------
// Activity: payments in and spends out, with the leaf and signature each spend used

function ActivityCard({ s, chain, activity }: { s: Snapshot; chain: Chain; activity?: Activity }) {
  const unit = useUnit()
  const byTx = new Map(s.txs.map((t) => [t.txid, t]))
  const rows = activity
    ? [
        ...[...activity.received].map(([txid, sats]) => ({ txid, kind: "in" as const, sats })),
        ...activity.spends.map((sp) => ({ txid: sp.txid, kind: "out" as const, sp })),
      ].sort((a, b) => (byTx.get(b.txid)?.height || Infinity) - (byTx.get(a.txid)?.height || Infinity))
    : []
  return (
    <Card>
      <CardHeader>
        <CardTitle>Activity</CardTitle>
        <CardDescription>Payments into this address, and each spend with the leaf it revealed and the signature it carried.</CardDescription>
      </CardHeader>
      <CardContent className="px-0 sm:px-6">
        {!activity ? (
          <div className="flex flex-col gap-2 px-4 sm:px-0">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : activity.error ? (
          <p className="px-4 py-6 text-center text-sm text-destructive sm:px-0">Couldn&apos;t read this wallet&apos;s transactions: {activity.error}</p>
        ) : rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground sm:px-0">Nothing yet. Both leaves are still hidden: the chain knows only this address&apos;s root.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4 sm:pl-2">Block</TableHead>
                <TableHead>Transaction</TableHead>
                <TableHead>What</TableHead>
                <TableHead className="pr-4 text-right sm:pr-2">Bytes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r, i) => {
                const h = byTx.get(r.txid)?.height ?? 0
                return (
                  <TableRow key={`${r.txid}:${i}`}>
                    <TableCell className="pl-4 font-mono text-xs text-muted-foreground sm:pl-2">{h > 0 ? fmt(h) : "mempool"}</TableCell>
                    <TableCell>
                      <TxLink s={s} txid={r.txid} />
                    </TableCell>
                    <TableCell className="text-sm">
                      {r.kind === "in" ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Received +{formatAmount(r.sats, unit)} <UnitLabel chain={chain} />
                        </span>
                      ) : (
                        <span className="flex flex-wrap items-center gap-1.5">
                          Spent via
                          <Badge className={r.sp.side === "pqc" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300"}>
                            {r.sp.side === "pqc" ? (r.sp.counter === null ? "SHRINCS stateless" : `SHRINCS #${r.sp.counter}`) : "ECC leaf"}
                          </Badge>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="pr-4 text-right font-mono text-xs text-muted-foreground sm:pr-2">
                      {r.kind === "out" ? `${fmt(r.sp.sig)} sig · ${fmt(r.sp.witness)} witness` : "—"}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
