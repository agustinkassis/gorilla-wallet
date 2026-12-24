"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import { ArrowLeftIcon, CoinsIcon, CopyIcon, EyeIcon, ExternalLinkIcon, KeyRoundIcon, NetworkIcon, SendIcon, ShieldAlertIcon, ShieldCheckIcon, SnowflakeIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { LabelEditor } from "@/components/label-editor"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Comb, Explain, LEAF_FILL, MerkleCard, Mini, Reveal, SCHEME_COPY, TabBar, TechnicalSwitch, fmt, useShrincsUsage, type LeafSide, type LeafState } from "@/components/p2mr-ui"
import { LeafDetail, ScriptView } from "@/components/p2mr-script"
import { copy, shorten } from "@/components/site-header"
import { UnitLabel, useUnit } from "@/components/units"
import { useWallet } from "@/components/wallet-provider"
import { P2MR_SCHEMES, SHRINCS_STATEFUL, SHRINCS_STRUCTURE, p2mrAt, p2mrModes, p2mrWitnessParts, p2mrWitnessSize, type P2mrKeys, type P2mrMode } from "@/lib/p2mr"
import { SL_SIGNATURE_SIZE, signatureSize } from "@/lib/shrincs"
import { cn } from "@/lib/utils"
import { CHAINS, formatAmount, type Account, type AddressInfo, type Chain, type Fees, type Snapshot, type Utxo } from "@/lib/wallet"

/** an input's non-witness part: outpoint 36 + empty scriptSig 1 + sequence 4 */
const INPUT_BASE = 41
/** a P2WPKH input today: 41 B + a 108 B witness, for scale */
const P2WPKH_VSIZE = (INPUT_BASE * 4 + 108) / 4
const RATES: [keyof Fees, string][] = [
  ["fastestFee", "Fastest"],
  ["halfHourFee", "30 min"],
  ["hourFee", "1 hour"],
  ["economyFee", "Economy"],
]
const vb = (n: number) => (Number.isInteger(n) ? fmt(n) : n.toFixed(2))

export function UtxoPage({ outpoint }: { outpoint: string }) {
  const { ready, chain, snapshots, account } = useWallet()
  const s = snapshots[chain]
  if (!ready || !s) return <Skeleton className="h-[640px] w-full rounded-xl" />
  const [txid, vout] = outpoint.split(":")
  const utxo = s.utxos.find((u) => u.txid === txid && String(u.vout) === vout)
  const info = utxo && s.addresses.find((a) => a.address === utxo.address)
  const back = (
    <Button asChild variant="ghost" size="sm" className="-ml-2 self-start text-muted-foreground">
      <Link href="/utxos">
        <ArrowLeftIcon /> UTXOs
      </Link>
    </Button>
  )
  if (!utxo || !info)
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {back}
        <Card className="mx-auto w-full max-w-md text-center">
          <CardHeader>
            <CardTitle>Not an unspent coin of this wallet</CardTitle>
            <CardDescription className="break-all">
              {outpoint} isn&apos;t among this wallet&apos;s {CHAINS[chain].label} coins: it may be spent already.
            </CardDescription>
          </CardHeader>
          {/^[0-9a-f]{64}$/.test(txid) && (
            <CardContent>
              <Button asChild variant="outline">
                <Link href={`/transactions/${txid}`}>The transaction that made it</Link>
              </Button>
            </CardContent>
          )}
        </Card>
      </div>
    )
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {back}
      {account?.p2mr ? (
        <P2mrCoin utxo={utxo} info={info} s={s} chain={chain} account={account} keys={account.p2mr} />
      ) : (
        <>
          <Hero utxo={utxo} info={info} s={s} chain={chain} path={account?.path} />
          <CostCard utxo={utxo} fees={s.fees} paths={[{ key: "p2wpkh", title: "P2WPKH", sub: "ECDSA secp256k1, not post-quantum", witness: 108, pq: false }]} />
        </>
      )}
    </div>
  )
}

function Hero({ utxo, info, s, chain, path, scheme, children }: { utxo: Utxo; info: AddressInfo; s: Snapshot; chain: Chain; path?: string; scheme?: P2mrKeys["scheme"]; children?: React.ReactNode }) {
  const unit = useUnit()
  const op = `${utxo.txid}:${utxo.vout}`
  const confs = utxo.height > 0 ? s.height - utxo.height + 1 : 0
  const made = s.txs.find((t) => t.txid === utxo.txid)
  const siblings = s.utxos.filter((u) => u.address === utxo.address).length - 1
  return (
    <Card className="relative overflow-hidden">
      <div className={cn("pointer-events-none absolute -top-20 -right-20 size-64 rounded-full opacity-20 blur-3xl", CHAINS[chain].bg)} />
      <CardHeader>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Coin</Badge>
          {path && <span className="font-mono text-xs">{`${path}/${info.change}/${info.index}`}</span>}
          {confs > 0 ? (
            <Badge variant="secondary">
              {fmt(confs)} confirmation{confs === 1 ? "" : "s"}
            </Badge>
          ) : (
            <Badge variant="secondary" className="bg-amber-500/15 text-amber-600 dark:text-amber-400">
              Unconfirmed
            </Badge>
          )}
          {utxo.frozen && (
            <Badge variant="outline" className="gap-1 text-sky-600 dark:text-sky-400">
              <SnowflakeIcon /> Frozen
            </Badge>
          )}
          {scheme && <Badge className="bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">{P2MR_SCHEMES[scheme].name} · P2MR</Badge>}
        </CardDescription>
        <CardTitle className="pt-1 font-mono text-sm leading-relaxed font-medium break-all sm:text-base">{op}</CardTitle>
        <CardAction className="flex gap-1">
          <Button variant="ghost" size="icon" aria-label="Copy outpoint" onClick={() => copy(op, "Outpoint copied")}>
            <CopyIcon />
          </Button>
          <Button asChild variant="ghost" size="icon" aria-label="Open in explorer">
            <a href={`${s.explorer}/tx/${utxo.txid}`} target="_blank" rel="noreferrer">
              <ExternalLinkIcon />
            </a>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-[auto_1fr_auto] sm:items-end sm:gap-8">
          <div>
            <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Value</div>
            <div className="mt-1">
              <span className="font-mono text-2xl font-semibold tabular-nums">{formatAmount(utxo.value, unit)}</span> <UnitLabel chain={chain} className={cn("text-sm", CHAINS[chain].text)} />
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
            <span>
              At{" "}
              <Link href={`/addresses/${utxo.address}`} className="font-mono text-foreground hover:underline">
                {shorten(utxo.address, 10)}
              </Link>{" "}
              ({info.change ? "change" : "receive"} #{info.index}){siblings > 0 && `, with ${siblings} more coin${siblings === 1 ? "" : "s"}`}
            </span>
            <span>
              Made by{" "}
              <Link href={`/transactions/${utxo.txid}`} className="font-mono text-foreground hover:underline">
                {shorten(utxo.txid, 6)}
              </Link>
              , output #{utxo.vout}
              {utxo.height > 0 && ` · block ${fmt(utxo.height)}`}
              {made?.label && ` · “${made.label}”`}
            </span>
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <LabelEditor chain={chain} type="output" target={op} value={utxo.label} />
            {!utxo.frozen && (
              <Button asChild size="sm">
                <Link href={`/send?chain=${chain}&utxos=${op}`}>
                  <SendIcon /> Spend this coin
                </Link>
              </Button>
            )}
          </div>
        </div>
        {children}
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// P2MR coin: cost per path, the wallet's SHRINCS budget, what each path reveals, the address's leaves

function P2mrCoin({ utxo, info, s, chain, account, keys }: { utxo: Utxo; info: AddressInfo; s: Snapshot; chain: Chain; account: Account; keys: P2mrKeys }) {
  const tree = useMemo(() => p2mrAt(keys, account.xpub, info.change, info.index), [keys, account.xpub, info.change, info.index])
  const usage = useShrincsUsage(chain, s, keys.shrincs)
  const reserved = account.shrincsUsed ?? 0
  const onChainNext = usage ? Math.max(-1, ...usage.counters.keys()) + 1 : 0
  // as the backend will pick it (lib/server/wallets reserveShrincs)
  const next = Math.max(reserved, onChainNext)
  const scheme = keys.scheme
  const [side, setSide] = useState<LeafSide>("pqc")
  const [tab, setTab] = useState("cost")
  const { ecc, pqc } = P2MR_SCHEMES[scheme]
  const modes = p2mrModes(scheme)
  const sig = (m: P2mrMode) => fmt(p2mrWitnessParts(scheme, m, next).sig)
  const paths = [
    {
      key: "stateful" as P2mrMode,
      title: "SHRINCS, stateful",
      sub: next < SHRINCS_STATEFUL ? `${pqc}: ${sig("stateful")} B to sign, key #${next}` : "keys used up: signs statelessly",
      witness: p2mrWitnessSize(scheme, "stateful", next),
      pq: true,
    },
    { key: "stateless" as P2mrMode, title: "SHRINCS, stateless", sub: `${pqc}: ${sig("stateless")} B to sign, no state`, witness: p2mrWitnessSize(scheme, "stateless", 0), pq: true },
    { key: "ecc" as P2mrMode, title: "Everyday", sub: `${ecc}: smallest, not post-quantum`, witness: p2mrWitnessSize(scheme, "ecc", 0), pq: false },
  ].sort((a, b) => modes.indexOf(a.key) - modes.indexOf(b.key)).filter((p) => modes.includes(p.key))
  return (
    <>
      <Hero utxo={utxo} info={info} s={s} chain={chain} path={account.path} scheme={scheme}>
        <p className="text-sm text-muted-foreground">
          Nothing about this coin&apos;s keys is public until it&apos;s spent. {tree.ecc ? "Spending picks one of its two leaves: the cost, the keys it uses and what becomes public all follow from that choice." : "Spending always takes secp256k1, P-521 and SHRINCS signatures together."}
        </p>
      </Hero>
      <Tabs value={tab} onValueChange={setTab} className="gap-6">
        <TabBar
          tabs={[
            { value: "cost", label: "Cost to spend", icon: CoinsIcon },
            { value: "budget", label: "SHRINCS budget", icon: KeyRoundIcon, count: `${Math.max(SHRINCS_STATEFUL - next, 0)}/${SHRINCS_STATEFUL}` },
            { value: "reveals", label: "What it reveals", icon: EyeIcon },
            { value: "tree", label: "Tree & scripts", icon: NetworkIcon },
          ]}
        >
          <TechnicalSwitch />
        </TabBar>
        <TabsContent value="cost">
          <CostCard utxo={utxo} fees={s.fees} paths={paths} />
        </TabsContent>
        <TabsContent value="budget">
          <BudgetCard usage={usage} reserved={reserved} next={next} />
        </TabsContent>
        <TabsContent value="reveals">
          <RevealCard scheme={scheme} s={s} utxo={utxo} usage={usage} />
        </TabsContent>
        <TabsContent value="tree" className="flex flex-col gap-6">
          <MerkleCard scheme={scheme} tree={tree} address={utxo.address} side={side} onSide={setSide}>
            <LeafDetail scheme={scheme} tree={tree} side={side} />
            <Reveal title="This coin's locking script" hint="34 B · all the chain stores">
              <ScriptView script={tree.script} where="output" />
            </Reveal>
          </MerkleCard>
        </TabsContent>
      </Tabs>
    </>
  )
}

type Path = { key: string; title: string; sub: string; witness: number; pq: boolean }

/** What one input costs: 41 B ×4 weight + its witness ×1, a quarter of it in vbytes, times the fee rate */
function CostCard({ utxo, fees, paths }: { utxo: Utxo; fees: Fees | null; paths: Path[] }) {
  const unit = useUnit()
  const rate = fees?.halfHourFee ?? 1
  const rows = paths.map((p) => ({ ...p, vsize: (INPUT_BASE * 4 + p.witness) / 4 }))
  const max = Math.max(...rows.map((r) => r.vsize))
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cost to spend</CardTitle>
        <CardDescription>What adding this coin to a transaction costs, through each of its paths.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-0 sm:px-6">
        <div className="flex flex-col gap-2 px-4 sm:px-0">
          {rows.map((r) => (
            <div key={r.key} className="grid grid-cols-[9rem_1fr_auto] items-center gap-3 text-xs">
              <span className="font-medium">{r.title}</span>
              <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full", !r.pq ? "bg-amber-500" : r.key === "stateless" ? "bg-violet-600" : "bg-fuchsia-500")} style={{ width: `${(r.vsize / max) * 100}%` }} />
              </div>
              <span className="font-mono tabular-nums">{vb(r.vsize)} vB</span>
            </div>
          ))}
          <div className="grid grid-cols-[9rem_1fr_auto] items-center gap-3 text-xs text-muted-foreground">
            <span>P2WPKH, for scale</span>
            <div className="h-2.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-zinc-400" style={{ width: `${(P2WPKH_VSIZE / max) * 100}%` }} />
            </div>
            <span className="font-mono tabular-nums">{vb(P2WPKH_VSIZE)} vB</span>
          </div>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4 sm:pl-2">Path</TableHead>
              <TableHead className="text-right">Witness</TableHead>
              <TableHead className="text-right">vsize</TableHead>
              {RATES.map(([k, label]) => (
                <TableHead key={k} className="hidden text-right md:table-cell">
                  {label}
                  {fees && <span className="block font-mono text-[10px] font-normal text-muted-foreground">{fees[k]} sat/vB</span>}
                </TableHead>
              ))}
              <TableHead className="pr-4 text-right sm:pr-2">Break-even</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const cost = Math.ceil(rate * r.vsize)
              const share = cost / utxo.value
              return (
                <TableRow key={r.key}>
                  <TableCell className="pl-4 sm:pl-2">
                    <div className="flex flex-col">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        {r.pq ? <ShieldCheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" /> : <ShieldAlertIcon className="size-3.5 text-amber-600 dark:text-amber-400" />}
                        {r.title}
                      </span>
                      <span className="text-xs text-muted-foreground">{r.sub}</span>
                      <span className={cn("text-xs md:hidden", share > 0.1 ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>
                        {fmt(cost)} sat at {rate} sat/vB
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">{fmt(r.witness)} B</TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">{vb(r.vsize)} vB</TableCell>
                  {RATES.map(([k]) => {
                    const fee = fees ? Math.ceil(fees[k] * r.vsize) : null
                    return (
                      <TableCell key={k} className={cn("hidden text-right font-mono text-xs tabular-nums md:table-cell", fee !== null && fee / utxo.value > 0.1 && "text-rose-600 dark:text-rose-400")}>
                        {fee !== null ? `${fmt(fee)} sat` : "—"}
                      </TableCell>
                    )
                  })}
                  <TableCell className="pr-4 text-right font-mono text-xs tabular-nums sm:pr-2" title="The fee rate at which spending this coin costs all of it">
                    {fmt(Math.floor(utxo.value / r.vsize))} sat/vB
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        <p className="px-4 text-xs text-muted-foreground sm:px-0">
          At {rate} sat/vB the cheapest path costs {fmt(Math.ceil(rate * Math.min(...rows.map((r) => r.vsize))))} sat of this coin&apos;s {formatAmount(utxo.value, unit)}.
        </p>
        <div className="flex flex-col gap-2 px-4 sm:px-0">
          <Explain label="How is the size worked out?">
            An input is {INPUT_BASE} bytes outside the witness (which coin, and its sequence), weighing 4 each, plus its witness, weighing 1 per byte: vsize = (4 × {INPUT_BASE} + witness) / 4. The transaction&apos;s own
            overhead and outputs (about {fmt(11 + 2 * 43)} vB for one payment and change) are paid once, however many coins go in.
          </Explain>
          <Explain label="What is break-even?">The fee rate at which spending this coin would cost all of it. Above that rate the coin is dust: worth less than the fee to move it.</Explain>
        </div>
      </CardContent>
    </Card>
  )
}

/** The wallet's 65 stateful keys: spending this coin takes the next one, shared with every other coin */
function BudgetCard({ className, usage, reserved, next }: { className?: string; usage?: ReturnType<typeof useShrincsUsage>; reserved: number; next: number }) {
  const state = (c: number): LeafState => (usage?.counters.has(c) ? "chain" : c === next ? "next" : c < next ? "reserved" : "free")
  const counts = Array.from({ length: SHRINCS_STATEFUL }, (_, c) => state(c)).reduce<Record<string, number>>((m, st) => ({ ...m, [st]: (m[st] ?? 0) + 1 }), {})
  const left = Math.max(SHRINCS_STATEFUL - next, 0)
  const [picked, setPicked] = useState<number | null>(null)
  const sel = picked ?? Math.min(next, SHRINCS_STATEFUL - 1)
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>SHRINCS budget</CardTitle>
        <CardDescription>
          One SHRINCS key signs for every coin of the wallet, so this coin draws on the same {SHRINCS_STATEFUL} one-time keys as the rest. Spent statefully now, it would take key
          #{next}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="grid grid-cols-3 gap-2">
          <Mini label="Stateful left" value={`${left} / ${SHRINCS_STATEFUL}`} />
          <Mini label="Next key" value={left ? `#${next}` : "none"} />
          <Mini label="Its signature" value={left ? `${fmt(signatureSize(SHRINCS_STRUCTURE, next))} B` : `${fmt(SL_SIGNATURE_SIZE)} B`} />
        </div>
        <div className="overflow-x-auto">
          <Comb state={state} selected={sel} onSelect={setPicked} />
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {(
            [
              ["chain", "used on chain"],
              ["reserved", "reserved or skipped, never on chain"],
              ["next", "this coin's, if spent now"],
              ["free", "free"],
            ] as const
          ).map(([st, label]) => (
            <li key={st} className="flex items-center gap-1.5">
              <svg className="size-3" viewBox="0 0 10 10">
                <rect x={1} y={1} width={8} height={8} rx={2} strokeWidth={1.5} className={LEAF_FILL[st]} />
              </svg>
              {label} <span className="font-mono text-muted-foreground">{counts[st] ?? 0}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Key #{sel}: {fmt(signatureSize(SHRINCS_STRUCTURE, sel))} B, {Math.min(sel + 1, SHRINCS_STATEFUL - 1)} hash{sel === 0 ? "" : "es"} of auth path up the comb.
          {reserved > (usage ? Math.max(-1, ...usage.counters.keys()) + 1 : reserved) &&
            ` The backend reserved up to #${reserved - 1} for signatures that never reached the chain: those keys are skipped, never reused.`}{" "}
          Each stateful spend takes one key per input; once they run out every SHRINCS spend is stateless ({fmt(SL_SIGNATURE_SIZE)} B).
          {usage && usage.stateless.length > 0 && ` ${usage.stateless.length} stateless signature${usage.stateless.length === 1 ? "" : "s"} so far.`}
        </p>
      </CardContent>
    </Card>
  )
}

/** What each path makes public, and what is public already */
function RevealCard({ className, scheme, s, utxo, usage }: { className?: string; scheme: P2mrKeys["scheme"]; s: Snapshot; utxo: Utxo; usage?: ReturnType<typeof useShrincsUsage> }) {
  const c = SCHEME_COPY[scheme]
  const signed = usage ? usage.counters.size + usage.stateless.length : 0
  const others = s.utxos.filter((u) => u.address === utxo.address && !(u.txid === utxo.txid && u.vout === utxo.vout))
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <EyeIcon className="size-4" /> What spending reveals
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
          <div className="font-medium">Through the {c.pqc.title}</div>
          <p className="mt-1 text-xs text-muted-foreground">
            Shows the wallet&apos;s SHRINCS key{{ tapscript: "", double: " and this address's secp256k1 and P-521 keys", always: " and this address's secp256k1 and P-521 keys", waystone: " and this address's P-521 key" }[scheme]}.{" "}
            {signed > 0 ? `It's public already: the wallet has signed ${signed} time${signed === 1 ? "" : "s"} with it.` : "Nothing has shown it yet."} A hash-based key gives a quantum
            computer nothing to work with.
          </p>
        </div>
        {c.ecc && <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
          <div className="font-medium">Through the {c.ecc.title}</div>
          <p className="mt-1 text-xs text-muted-foreground">
            Shows this address&apos;s {P2MR_SCHEMES[scheme].ecc} key{scheme === "double" ? "s" : ""}. A quantum computer that sees {scheme === "double" ? "them" : "it"} could forge signatures for that leaf
            {others.length > 0 ? `, and this address still holds ${others.length} more coin${others.length === 1 ? "" : "s"}: spend them together, or through SHRINCS.` : "."}
            {c.ecc.tripwire && " SHRINCSNET's Tripwire would also disable this leaf."}
          </p>
        </div>}
      </CardContent>
    </Card>
  )
}
