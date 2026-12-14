"use client"

import { useEffect, useState, type ReactNode } from "react"
import { ArrowLeftIcon, ExternalLinkIcon, Loader2Icon, SearchIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { CHAINS } from "@/lib/chains"
import { http, useModule } from "@/lib/modules/sdk"
import type { ModuleInit } from "@/lib/modules/types"
import { cn } from "@/lib/utils"

// mempool.space REST API shapes (the parts shown)
type Out = { value: number; scriptpubkey_address?: string; scriptpubkey_type: string }
type Status = { confirmed: boolean; block_height?: number; block_hash?: string; block_time?: number }
type Tx = { txid: string; size: number; weight: number; fee: number; vin: { txid: string; vout: number; is_coinbase: boolean; prevout: Out | null }[]; vout: Out[]; status: Status }
type Block = {
  id: string; height: number; timestamp: number; tx_count: number; size: number; weight: number; difficulty?: number; previousblockhash?: string; merkle_root?: string; nonce?: number
  extras?: { medianFee?: number; feeRange?: number[]; totalFees?: number; reward?: number; pool?: { name: string } }
}
type Projected = { blockVSize: number; nTx: number; totalFees: number; medianFee: number; feeRange: number[] }
type Fees = { fastestFee: number; halfHourFee: number; hourFee: number; economyFee: number; minimumFee: number }
type Mempool = { count: number; vsize: number; total_fee: number }
type Difficulty = { progressPercent: number; difficultyChange: number; remainingBlocks: number; estimatedRetargetDate: number }
type Recent = { txid: string; fee: number; vsize: number; value: number }
type Stats = { funded_txo_sum: number; spent_txo_sum: number; tx_count: number }
type Address = { address: string; chain_stats: Stats; mempool_stats: Stats }
type Route = { kind: "home" } | { kind: "block" | "tx" | "address"; id: string }

const TYPES: Record<string, string> = { v0_p2wpkh: "P2WPKH", v0_p2wsh: "P2WSH", v1_p2tr: "P2TR", v2_p2mr: "P2MR", p2pkh: "P2PKH", p2sh: "P2SH", op_return: "OP_RETURN", p2pk: "P2PK", multisig: "Multisig" }
const short = (s: string, n = 8) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s)
const rate = (fee: number, weight: number) => fee / (weight / 4)
const ago = (s: number) => (s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86_400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86_400)} d ago`)
const num = (n: number, digits = 0) => n.toLocaleString(undefined, { maximumFractionDigits: digits })

export default function ExplorerModule() {
  const m = useModule()
  return m && <Explorer m={m} />
}

function Explorer({ m }: { m: ModuleInit }) {
  const { explorer: base, unit, label, chain, height } = m.info
  const [route, setRoute] = useState<Route>({ kind: "home" })
  const [back, setBack] = useState<Route[]>([])
  const [query, setQuery] = useState("")
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000)
    return () => clearInterval(tick)
  }, [])

  /** GET from the chain's mempool API: JSON when it says so, text otherwise (heights, hashes). */
  const get = async <T,>(path: string): Promise<T> => {
    const r = await http.fetch(`${base}/api${path}`)
    if (r.status >= 400) throw new Error(r.status === 404 ? "Not found" : r.body.slice(0, 200) || `HTTP ${r.status}`)
    return (r.contentType?.includes("json") ? JSON.parse(r.body) : r.body.trim()) as T
  }
  const go = (next: Route) => {
    setBack((b) => [...b, route])
    setRoute(next)
    setError(null)
  }
  const sats = (v: number) => `${(v / 1e8).toFixed(8)} ${unit}`
  const ctx: Ctx = { get, go, sats, now, unit, height, chainBg: CHAINS[chain].bg }

  const search = async (e: React.FormEvent) => {
    e.preventDefault()
    const q = query.trim()
    if (!q) return
    setSearching(true)
    setError(null)
    try {
      if (/^\d+$/.test(q)) go({ kind: "block", id: await get<string>(`/block-height/${q}`) })
      else if (/^[0-9a-f]{64}$/i.test(q)) go(await get<Tx>(`/tx/${q}`).then(() => ({ kind: "tx" as const, id: q }), () => ({ kind: "block" as const, id: q })))
      else go({ kind: "address", id: q })
      setQuery("")
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSearching(false)
    }
  }

  if (!base)
    return (
      <Card>
        <CardHeader>
          <CardTitle>No explorer for {label}</CardTitle>
          <CardDescription>This chain has no mempool API configured. Add one in Settings → Networks.</CardDescription>
        </CardHeader>
      </Card>
    )

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={search} className="flex items-center gap-2">
        {back.length > 0 && (
          <Button type="button" variant="outline" size="icon" aria-label="Back" onClick={() => (setRoute(back.at(-1)!), setBack(back.slice(0, -1)), setError(null))}>
            <ArrowLeftIcon />
          </Button>
        )}
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${label}: block height or hash, txid, address`} className="font-mono text-sm" />
        <Button type="submit" disabled={searching}>
          {searching ? <Loader2Icon className="animate-spin" /> : <SearchIcon />} Search
        </Button>
      </form>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {route.kind === "home" && <Home key={height} ctx={ctx} label={label} />}
      {route.kind === "block" && <BlockView key={route.id} ctx={ctx} id={route.id} />}
      {route.kind === "tx" && <TxView key={route.id} ctx={ctx} id={route.id} />}
      {route.kind === "address" && <AddressView key={route.id} ctx={ctx} id={route.id} />}
      <a className="inline-flex items-center gap-1 self-end text-xs text-muted-foreground hover:underline" href={route.kind === "home" ? base : `${base}/${route.kind}/${route.id}`} target="_blank" rel="noreferrer">
        Open on {new URL(base).host} <ExternalLinkIcon className="size-3" />
      </a>
    </div>
  )
}

type Ctx = { get: <T>(path: string) => Promise<T>; go: (r: Route) => void; sats: (v: number) => string; now: number; unit: string; height: number; chainBg: string }

/** Loads `path` once per mount (the views are keyed by what they show, home by height). */
function useGet<T>(ctx: Ctx, path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: string }>({})
  useEffect(() => {
    if (path) ctx.get<T>(path).then((data) => setState({ data }), (e: Error) => setState({ error: e.message }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ctx.get is the same API for this mount
  }, [path])
  return state
}

const Link = ({ onClick, children, className }: { onClick: () => void; children: ReactNode; className?: string }) => (
  <button type="button" onClick={onClick} className={cn("font-mono text-xs text-primary hover:underline", className)}>
    {children}
  </button>
)
const Loading = ({ error }: { error?: string }) => (error ? <p className="text-sm text-destructive">{error}</p> : <p className="text-sm text-muted-foreground">Loading…</p>)
const Field = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="flex justify-between gap-4 border-b py-1.5 text-sm last:border-0">
    <span className="text-muted-foreground">{k}</span>
    <span className="min-w-0 truncate text-right font-mono text-xs leading-5">{children}</span>
  </div>
)

function Home({ ctx, label }: { ctx: Ctx; label: string }) {
  const blocks = useGet<Block[]>(ctx, "/v1/blocks")
  const projected = useGet<Projected[]>(ctx, "/v1/fees/mempool-blocks")
  const fees = useGet<Fees>(ctx, "/v1/fees/recommended")
  const mempool = useGet<Mempool>(ctx, "/mempool")
  const diff = useGet<Difficulty>(ctx, "/v1/difficulty-adjustment")
  const recent = useGet<Recent[]>(ctx, "/mempool/recent")
  return (
    <>
      <div className="flex gap-3 overflow-x-auto pb-2">
        {[...(projected.data ?? []).slice(0, 4)].reverse().map((p, i, all) => (
          <Cube key={`p${i}`} className="bg-gradient-to-b from-slate-400 to-slate-700" top={`~${num(p.medianFee, 1)} sat/vB`} range={p.feeRange} fees={p.totalFees} n={p.nTx} foot={all.length - i === 1 ? "next block" : `in ${all.length - i} blocks`} ctx={ctx} />
        ))}
        <div className="w-px shrink-0 border-l-2 border-dashed border-muted-foreground/40" />
        {(blocks.data ?? []).slice(0, 6).map((b) => (
          <Cube
            key={b.id}
            className={cn(ctx.chainBg, "bg-gradient-to-b from-white/10 to-black/30")}
            title={String(b.height)}
            top={b.extras?.medianFee !== undefined ? `~${num(b.extras.medianFee, 1)} sat/vB` : `${num(b.size / 1e6, 2)} MB`}
            range={b.extras?.feeRange}
            fees={b.extras?.totalFees}
            n={b.tx_count}
            foot={b.extras?.pool?.name && b.extras.pool.name !== "Unknown" ? b.extras.pool.name : ago(ctx.now - b.timestamp)}
            onClick={() => ctx.go({ kind: "block", id: b.id })}
            ctx={ctx}
          />
        ))}
        {!blocks.data && <Loading error={blocks.error} />}
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Transaction fees</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-4 gap-2 text-center">
            {fees.data
              ? ([["No priority", fees.data.economyFee], ["Low", fees.data.hourFee], ["Medium", fees.data.halfHourFee], ["High", fees.data.fastestFee]] as const).map(([k, v]) => (
                  <div key={k}>
                    <div className="text-xs text-muted-foreground">{k}</div>
                    <div className="font-mono text-sm">{num(v, 1)}</div>
                    <div className="text-[10px] text-muted-foreground">sat/vB</div>
                  </div>
                ))
              : <Loading error={fees.error} />}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Mempool</CardTitle>
          </CardHeader>
          <CardContent>
            {mempool.data ? (
              <>
                <Field k="Transactions">{num(mempool.data.count)}</Field>
                <Field k="Size">{num(mempool.data.vsize / 1e6, 2)} vMB · ~{Math.max(1, Math.ceil(mempool.data.vsize / 1e6))} blocks</Field>
                <Field k="Total fees">{ctx.sats(mempool.data.total_fee)}</Field>
              </>
            ) : (
              <Loading error={mempool.error} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Difficulty adjustment</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {diff.data ? (
              <>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className={cn("h-full", ctx.chainBg)} style={{ width: `${diff.data.progressPercent}%` }} />
                </div>
                <Field k="Estimate">
                  <span className={diff.data.difficultyChange >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>
                    {diff.data.difficultyChange >= 0 ? "+" : ""}
                    {num(diff.data.difficultyChange, 2)}%
                  </span>
                </Field>
                <Field k="In">
                  {num(diff.data.remainingBlocks)} blocks · {new Date(diff.data.estimatedRetargetDate).toLocaleDateString()}
                </Field>
              </>
            ) : (
              <Loading error={diff.error} />
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Latest transactions</CardTitle>
          <CardDescription>Just seen in {label}&apos;s mempool</CardDescription>
        </CardHeader>
        <CardContent>
          {recent.data ? (
            <div className="flex flex-col">
              {recent.data.map((t) => (
                <div key={t.txid} className="flex items-center justify-between gap-3 border-b py-1.5 last:border-0">
                  <Link onClick={() => ctx.go({ kind: "tx", id: t.txid })}>{short(t.txid, 10)}</Link>
                  <span className="font-mono text-xs text-muted-foreground">
                    {num(t.fee / t.vsize, 1)} sat/vB · {ctx.sats(t.value)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <Loading error={recent.error} />
          )}
        </CardContent>
      </Card>
    </>
  )
}

/** A block, mined or projected, as mempool.space draws it. */
function Cube({ className, title, top, range, fees, n, foot, onClick, ctx }: { className: string; title?: string; top: string; range?: number[]; fees?: number; n: number; foot: string; onClick?: () => void; ctx: Ctx }) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-1">
      <span className="h-4 font-mono text-xs text-primary">{title}</span>
      <button type="button" disabled={!onClick} onClick={onClick} className={cn("flex size-28 flex-col items-center justify-center gap-0.5 rounded-md p-2 text-center text-white shadow-md transition enabled:hover:scale-105", className)}>
        <span className="text-xs font-medium">{top}</span>
        {range && range.length > 1 && <span className="text-[10px] opacity-80">{num(range[0], 1)} – {num(range.at(-1)!, 1)} sat/vB</span>}
        {fees !== undefined && <span className="text-sm font-semibold">{num(fees / 1e8, 3)} {ctx.unit}</span>}
        <span className="text-[10px] opacity-80">{num(n)} txs</span>
      </button>
      <span className="max-w-28 truncate text-[10px] text-muted-foreground">{foot}</span>
    </div>
  )
}

function BlockView({ ctx, id }: { ctx: Ctx; id: string }) {
  const [block, setBlock] = useState<{ data?: Block; error?: string }>({})
  const [page, setPage] = useState(0)
  useEffect(() => {
    // the v1 endpoint adds fee stats and the pool; plain esplora servers only have /block
    ctx.get<Block>(`/v1/block/${id}`).catch(() => ctx.get<Block>(`/block/${id}`)).then((data) => setBlock({ data }), (e: Error) => setBlock({ error: e.message }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by id
  }, [id])
  const txs = useGet<Tx[]>(ctx, `/block/${id}/txs/${page * 25}`)
  const b = block.data
  if (!b) return <Loading error={block.error} />
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Block {num(b.height)}</CardTitle>
          <CardDescription className="break-all font-mono text-xs">{b.id}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-x-8 md:grid-cols-2">
          <div>
            <Field k="Timestamp">{new Date(b.timestamp * 1000).toLocaleString()} ({ago(ctx.now - b.timestamp)})</Field>
            <Field k="Confirmations">{num(ctx.height - b.height + 1)}</Field>
            <Field k="Size">{num(b.size / 1e6, 3)} MB · {num(b.weight / 4e6, 3)} MvB</Field>
            <Field k="Transactions">{num(b.tx_count)}</Field>
            {b.extras?.pool && b.extras.pool.name !== "Unknown" && <Field k="Miner">{b.extras.pool.name}</Field>}
          </div>
          <div>
            {b.extras?.medianFee !== undefined && <Field k="Median fee">~{num(b.extras.medianFee, 1)} sat/vB</Field>}
            {b.extras?.totalFees !== undefined && <Field k="Total fees">{ctx.sats(b.extras.totalFees)}</Field>}
            {b.extras?.reward !== undefined && <Field k="Subsidy + fees">{ctx.sats(b.extras.reward)}</Field>}
            {b.difficulty !== undefined && <Field k="Difficulty">{b.difficulty < 1 ? b.difficulty.toPrecision(4) : num(b.difficulty, 2)}</Field>}
            {b.previousblockhash && (
              <Field k="Previous">
                <Link onClick={() => ctx.go({ kind: "block", id: b.previousblockhash! })}>{short(b.previousblockhash)}</Link>
              </Field>
            )}
          </div>
        </CardContent>
      </Card>
      <TxList ctx={ctx} title={`Transactions ${page * 25 + 1}–${Math.min((page + 1) * 25, b.tx_count)} of ${num(b.tx_count)}`} txs={txs.data} error={txs.error} />
      <div className="flex justify-center gap-2">
        <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <Button variant="outline" size="sm" disabled={(page + 1) * 25 >= b.tx_count} onClick={() => setPage(page + 1)}>
          Next
        </Button>
      </div>
    </>
  )
}

function TxView({ ctx, id }: { ctx: Ctx; id: string }) {
  const { data: tx, error } = useGet<Tx>(ctx, `/tx/${id}`)
  if (!tx) return <Loading error={error} />
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Transaction
            {tx.status.confirmed ? <Badge variant="outline">{num(ctx.height - tx.status.block_height! + 1)} confirmations</Badge> : <Badge>Unconfirmed</Badge>}
          </CardTitle>
          <CardDescription className="break-all font-mono text-xs">{tx.txid}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-x-8 md:grid-cols-2">
          <div>
            {tx.status.block_hash && (
              <Field k="Block">
                <Link onClick={() => ctx.go({ kind: "block", id: tx.status.block_hash! })}>{num(tx.status.block_height!)}</Link>
              </Field>
            )}
            {tx.status.block_time && <Field k="Time">{new Date(tx.status.block_time * 1000).toLocaleString()}</Field>}
            <Field k="Size">
              {num(tx.size)} B · {num(tx.weight / 4, 2)} vB
            </Field>
          </div>
          <div>
            <Field k="Fee">{ctx.sats(tx.fee)}</Field>
            <Field k="Fee rate">{num(rate(tx.fee, tx.weight), 2)} sat/vB</Field>
            <Field k="Total out">{ctx.sats(tx.vout.reduce((s, o) => s + o.value, 0))}</Field>
          </div>
        </CardContent>
      </Card>
      <TxList ctx={ctx} title="Inputs & outputs" txs={[tx]} full />
    </>
  )
}

function AddressView({ ctx, id }: { ctx: Ctx; id: string }) {
  const { data: a, error } = useGet<Address>(ctx, `/address/${id}`)
  const [txs, setTxs] = useState<Tx[] | null>(null)
  const [more, setMore] = useState(true)
  useEffect(() => {
    ctx.get<Tx[]>(`/address/${id}/txs`).then(setTxs, () => setTxs([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by id
  }, [id])
  // confirmed history pages after the last confirmed tx shown
  const loadMore = () => {
    const last = txs?.filter((t) => t.status.confirmed).at(-1)
    if (!last) return setMore(false)
    ctx.get<Tx[]>(`/address/${id}/txs/chain/${last.txid}`).then((next) => (setTxs([...txs!, ...next]), setMore(next.length === 25)), () => setMore(false))
  }
  if (!a) return <Loading error={error} />
  const bal = (s: Stats) => s.funded_txo_sum - s.spent_txo_sum
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Address</CardTitle>
          <CardDescription className="break-all font-mono text-xs">{a.address}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-x-8 md:grid-cols-2">
          <div>
            <Field k="Balance">{ctx.sats(bal(a.chain_stats) + bal(a.mempool_stats))}</Field>
            {bal(a.mempool_stats) !== 0 && <Field k="Unconfirmed">{ctx.sats(bal(a.mempool_stats))}</Field>}
          </div>
          <div>
            <Field k="Transactions">{num(a.chain_stats.tx_count + a.mempool_stats.tx_count)}</Field>
            <Field k="Received">{ctx.sats(a.chain_stats.funded_txo_sum + a.mempool_stats.funded_txo_sum)}</Field>
          </div>
        </CardContent>
      </Card>
      <TxList ctx={ctx} title="Transactions" txs={txs ?? undefined} address={a.address} />
      {txs && txs.length >= 25 && more && (
        <Button variant="outline" size="sm" className="self-center" onClick={loadMore}>
          Load more
        </Button>
      )}
    </>
  )
}

/** Transactions as inputs → outputs; `address` highlights it and shows its net change, `full` lists every in/out. */
function TxList({ ctx, title, txs, error, address, full }: { ctx: Ctx; title: string; txs?: Tx[]; error?: string; address?: string; full?: boolean }) {
  const max = full ? Infinity : 4
  const side = (items: { key: string; out: Out | null; onClick?: () => void; coinbase?: boolean }[]) => (
    <ul className="flex min-w-0 flex-1 flex-col gap-1">
      {items.slice(0, max).map(({ key, out, onClick, coinbase }) => (
        <li key={key} className={cn("flex items-center justify-between gap-2 rounded px-1.5 py-0.5", out?.scriptpubkey_address === address && address && "bg-primary/10")}>
          <span className="flex min-w-0 items-center gap-1">
            {onClick && (
              <button type="button" onClick={onClick} className="text-muted-foreground hover:text-primary" aria-label="Previous transaction">
                ←
              </button>
            )}
            {coinbase ? (
              <span className="text-xs text-muted-foreground">Coinbase (new coins)</span>
            ) : out?.scriptpubkey_address ? (
              <Link className="truncate" onClick={() => ctx.go({ kind: "address", id: out.scriptpubkey_address! })}>
                {full ? out.scriptpubkey_address : short(out.scriptpubkey_address, 10)}
              </Link>
            ) : (
              <span className="font-mono text-xs text-muted-foreground">{TYPES[out?.scriptpubkey_type ?? ""] ?? out?.scriptpubkey_type ?? "?"}</span>
            )}
            {out && TYPES[out.scriptpubkey_type] && out.scriptpubkey_address && (
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                {TYPES[out.scriptpubkey_type]}
              </Badge>
            )}
          </span>
          {out && <span className="shrink-0 font-mono text-xs">{ctx.sats(out.value)}</span>}
        </li>
      ))}
      {items.length > max && <li className="px-1.5 text-xs text-muted-foreground">+{items.length - max} more</li>}
    </ul>
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!txs && <Loading error={error} />}
        {txs?.length === 0 && <p className="text-sm text-muted-foreground">None</p>}
        {txs?.map((tx) => {
          const delta = address && tx.vout.filter((o) => o.scriptpubkey_address === address).reduce((s, o) => s + o.value, 0) - tx.vin.filter((i) => i.prevout?.scriptpubkey_address === address).reduce((s, i) => s + i.prevout!.value, 0)
          return (
            <div key={tx.txid} className="flex flex-col gap-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link onClick={() => ctx.go({ kind: "tx", id: tx.txid })}>{short(tx.txid, 12)}</Link>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {num(rate(tx.fee, tx.weight), 1)} sat/vB
                  {tx.status.confirmed ? ` · #${num(tx.status.block_height!)}` : <Badge variant="secondary">mempool</Badge>}
                  {address && (
                    <span className={cn("font-mono", (delta as number) >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
                      {(delta as number) >= 0 ? "+" : ""}
                      {ctx.sats(delta as number)}
                    </span>
                  )}
                </span>
              </div>
              <div className="flex flex-col gap-2 md:flex-row md:gap-4">
                {side(tx.vin.map((i) => ({ key: `${i.txid}:${i.vout}`, out: i.prevout, coinbase: i.is_coinbase, onClick: i.is_coinbase ? undefined : () => ctx.go({ kind: "tx", id: i.txid }) })))}
                <span className="hidden self-center text-muted-foreground md:block">→</span>
                {side(tx.vout.map((o, n) => ({ key: String(n), out: o })))}
              </div>
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}
