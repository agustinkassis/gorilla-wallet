"use client"

// The pieces both P2MR pages draw with: colored byte parts, their bars and legends, SHRINCS's comb of stateful keys,
// and the Merkle tree of a P2MR output.
import { useEffect, useState, useSyncExternalStore } from "react"
import { CheckIcon, ChevronRightIcon, InfoIcon, XIcon, type LucideIcon } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { TabsList, TabsTrigger } from "@/components/ui/tabs"
import { bytesToHex } from "@noble/hashes/utils.js"
import { shorten } from "@/components/site-header"
import { api } from "@/lib/api"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { SHRINCS_STATEFUL, SHRINCS_STRUCTURE, leafHash, readP2mrWitness, tapBranch, type P2mrScheme, type P2mrTree } from "@/lib/p2mr"
import { parseTxHex } from "@/lib/tx"
import type { Chain, Snapshot } from "@/lib/wallet"
import { signatureParts } from "@/lib/shrincs"
import { cn } from "@/lib/utils"

export const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export const fmt = (n: number) => n.toLocaleString("en-US")

// ---------------------------------------------------------------------------------------------------------------
// Layout: tabs to split a page, and two ways to keep data out of the way until it's asked for

/** "Technical data" on: every Reveal starts open (kept in this browser) */
const TECH_KEY = "gorilla:p2mr-technical"
const techListeners = new Set<() => void>()
const subscribeTech = (f: () => void) => (techListeners.add(f), () => void techListeners.delete(f))
export const useTechnical = () =>
  useSyncExternalStore(
    subscribeTech,
    () => localStorage.getItem(TECH_KEY) === "1",
    () => false,
  )
export function TechnicalSwitch({ className }: { className?: string }) {
  const on = useTechnical()
  return (
    <label className={cn("flex shrink-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none", className)} title="Open every hex, opcode and formula section">
      <Switch
        size="sm"
        checked={on}
        onCheckedChange={(v) => {
          localStorage.setItem(TECH_KEY, v ? "1" : "0")
          techListeners.forEach((f) => f())
        }}
      />
      Technical data
    </label>
  )
}

/** A section that stays folded until asked for: bytes, opcodes, formulas. `hint` sums it up while closed. */
/** `inline`: a text link instead of a box, for data inside a sentence or a step */
export function Reveal({ title, hint, open, inline, className, children }: { title: React.ReactNode; hint?: React.ReactNode; open?: boolean; inline?: boolean; className?: string; children: React.ReactNode }) {
  const tech = useTechnical()
  if (inline)
    return (
      <details key={String(tech)} open={open ?? tech} className={cn("group/reveal text-xs", className)}>
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md text-muted-foreground select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none group-open/reveal:text-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon className="size-3.5 transition-transform group-open/reveal:rotate-90" />
          {title}
          {hint && <span className="font-mono text-muted-foreground">· {hint}</span>}
        </summary>
        <div className="mt-2 flex flex-col gap-2 leading-relaxed text-muted-foreground">{children}</div>
      </details>
    )
  return (
    <details key={String(tech)} open={open ?? tech} className={cn("group/reveal rounded-xl border bg-muted/20 open:bg-muted/30", className)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-medium select-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-open/reveal:rotate-90" />
        <span className="min-w-0 flex-1">{title}</span>
        {hint && <span className="shrink-0 pl-2 text-right font-mono text-xs font-normal text-muted-foreground max-sm:max-w-[40%]">{hint}</span>}
      </summary>
      <div className="flex flex-col gap-3 border-t px-3 py-3">{children}</div>
    </details>
  )
}

/** A question the page answers only when asked: "Why?", "What is this?" */
export function Explain({ label = "What is this?", className, children }: { label?: string; className?: string; children: React.ReactNode }) {
  return (
    <details className={cn("group/explain text-xs", className)}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md text-muted-foreground select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none group-open/explain:text-foreground [&::-webkit-details-marker]:hidden">
        <InfoIcon className="size-3.5" />
        {label}
      </summary>
      <div className="mt-2 rounded-lg border-l-2 border-indigo-500/50 bg-indigo-500/5 px-3 py-2 leading-relaxed text-muted-foreground">{children}</div>
    </details>
  )
}

export type TabDef = { value: string; label: string; icon?: LucideIcon; count?: React.ReactNode }
/** The tab strip of a page (inside a <Tabs>): scrolls sideways on a phone */
export function TabBar({ tabs, children }: { tabs: TabDef[]; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="-mx-1 min-w-0 overflow-x-auto px-1 [scrollbar-width:none]">
        <TabsList className="h-10! w-max justify-start gap-1 rounded-xl p-1">
          {tabs.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="flex-none gap-1.5 rounded-lg px-3">
              {t.icon && <t.icon className="size-3.5" />}
              {t.label}
              {t.count !== undefined && <span className="rounded-full bg-foreground/10 px-1.5 font-mono text-[10px] tabular-nums">{t.count}</span>}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {children}
    </div>
  )
}

export const Mini = ({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "good" | "warn" }) => (
  <div className="rounded-xl border bg-card px-3 py-2">
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className={cn("font-mono text-base font-semibold tabular-nums", tone === "good" && "text-emerald-600 dark:text-emerald-400", tone === "warn" && "text-amber-600 dark:text-amber-400")}>{value}</div>
    {sub && <div className="truncate text-[11px] text-muted-foreground">{sub}</div>}
  </div>
)

export const Code = ({ className, children }: { className?: string; children: React.ReactNode }) => <code className={cn("rounded bg-muted px-1 font-mono text-[11px] text-foreground", className)}>{children}</code>

// ---------------------------------------------------------------------------------------------------------------
// Colors: one per kind of byte, shared by the scripts, signatures and the legend

export const TONES = {
  op: { bar: "bg-zinc-400 dark:bg-zinc-500", text: "text-zinc-500 dark:text-zinc-400", dot: "bg-zinc-400 dark:bg-zinc-500" },
  type: { bar: "bg-sky-500", text: "text-sky-600 dark:text-sky-400", dot: "bg-sky-500" },
  ecc: { bar: "bg-amber-500", text: "text-amber-600 dark:text-amber-400", dot: "bg-amber-500" },
  seed: { bar: "bg-violet-300 dark:bg-violet-300/80", text: "text-violet-500 dark:text-violet-300", dot: "bg-violet-300" },
  sl: { bar: "bg-violet-600", text: "text-violet-700 dark:text-violet-400", dot: "bg-violet-600" },
  sf: { bar: "bg-fuchsia-500", text: "text-fuchsia-600 dark:text-fuchsia-400", dot: "bg-fuchsia-500" },
  hash: { bar: "bg-indigo-500", text: "text-indigo-600 dark:text-indigo-400", dot: "bg-indigo-500" },
  sibling: { bar: "bg-slate-400 dark:bg-slate-500", text: "text-slate-500 dark:text-slate-400", dot: "bg-slate-400" },
} as const
export type Tone = keyof typeof TONES
export type Part = { label: string; size: number; tone: Tone; note?: string }

export const op = (label: string, size = 1, note?: string): Part => ({ label, size, tone: "op", note })
export const SHRINCS_KEY: Part[] = [
  { label: "pk_seed", size: 16, tone: "seed", note: "public seed: it tweaks every hash of this key" },
  { label: "sl_root", size: 16, tone: "sl", note: "stateless root: the top of the SLH-DSA-style hypertree" },
  { label: "sf_root", size: 16, tone: "sf", note: `stateful root: the top of the FXMSS tree of ${SHRINCS_STATEFUL} one-time keys` },
]

export const SIG_FIELDS: Record<string, Omit<Part, "size">> = {
  height: { label: "Height", tone: "type", note: "255 − the leaf's depth: which one-time key signed" },
  R: { label: "R", tone: "seed", note: "randomizer mixed into the message hash" },
  index: { label: "Index", tone: "type", note: "the leaf's position at that depth" },
  grind: { label: "Grind", tone: "op", note: "WOTS+C counter, retried until the digest's chunks add up to a fixed sum (no checksum chains)" },
  wots: { label: "WOTS+C", tone: "sf", note: "the one-time signature: 32 hash chains × 16 B" },
  auth: { label: "Auth path", tone: "hash", note: "sibling hashes from the leaf up to sf_root, 16 B per level" },
  marker: { label: "0xff", tone: "type", note: "no stateful leaf: a stateless signature" },
  fors: { label: "FORS", tone: "sl", note: "few-time signature: 10 trees of height 13 pick leaves from the message hash" },
  hypertree: { label: "Hypertree", tone: "seed", note: "5 XMSS layers of height 9 certify the FORS key up to sl_root" },
}
/** The fields of a SHRINCS signature: stateful at `counter` (65 and past: stateless), or stateless (null). */
export const shrincsParts = (counter: number | null): Part[] =>
  signatureParts(SHRINCS_STRUCTURE, counter).parts.map(([key, size]) => ({ ...SIG_FIELDS[key], size }))

export const hexLines = (b: Uint8Array) => {
  const h = bytesToHex(b)
  return [h.slice(0, 32), h.slice(32)]
}

/** A byte string split into labeled parts: a proportional bar, the hex colored by part, and a legend. */
export function Bytes({ bytes, parts, fold }: { bytes: Uint8Array; parts: Part[]; fold?: boolean }) {
  const [hover, setHover] = useState<number | null>(null)
  const starts = parts.map((_, i) => parts.slice(0, i).reduce((n, p) => n + p.size, 0))
  const slices = parts.map((p, i) => bytes.slice(starts[i], starts[i] + p.size))
  const hex = (
    <code className="block max-h-72 overflow-y-auto rounded-lg bg-background/60 p-2 font-mono text-[11px] leading-relaxed break-all">
      {slices.map((b, i) => (
        <span key={i} className={cn(TONES[parts[i].tone].text, hover !== null && hover !== i && "opacity-30", "transition-opacity")} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
          {bytesToHex(b)}
        </span>
      ))}
    </code>
  )
  return (
    <div className="flex flex-col gap-2">
      <SizeBar parts={parts} hover={hover} onHover={setHover} />
      {!fold && hex}
      <Legend parts={parts} hover={hover} onHover={setHover} />
      {fold && (
        <Reveal inline title="Show the bytes" hint={`${fmt(bytes.length)} B`}>
          {hex}
        </Reveal>
      )}
    </div>
  )
}

export function SizeBar({ parts, hover, onHover, total, className }: { parts: Part[]; hover?: number | null; onHover?: (i: number | null) => void; total?: number; className?: string }) {
  const sum = parts.reduce((n, p) => n + p.size, 0)
  return (
    <div className={cn("flex h-3 w-full gap-px overflow-hidden rounded-full bg-muted", className)}>
      {parts.map((p, i) => (
        <div
          key={i}
          title={`${p.label} · ${fmt(p.size)} B`}
          className={cn("h-full min-w-1 transition-opacity", TONES[p.tone].bar, hover != null && hover !== i && "opacity-30")}
          style={{ flexGrow: p.size, flexBasis: 0 }}
          onMouseEnter={() => onHover?.(i)}
          onMouseLeave={() => onHover?.(null)}
        />
      ))}
      {total !== undefined && total > sum && <div style={{ flexGrow: total - sum, flexBasis: 0 }} />}
    </div>
  )
}

/** `compact`: labels and sizes on one wrapping line, the notes as tooltips */
export function Legend({ parts, hover, onHover, compact }: { parts: Part[]; hover?: number | null; onHover?: (i: number | null) => void; compact?: boolean }) {
  if (compact)
    return (
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {parts.map((p, i) => (
          <li key={i} title={p.note} className={cn("flex items-center gap-1.5 transition-opacity", hover != null && hover !== i && "opacity-40")} onMouseEnter={() => onHover?.(i)} onMouseLeave={() => onHover?.(null)}>
            <span className={cn("size-2 shrink-0 rounded-full", TONES[p.tone].dot)} />
            <span className="font-medium">{p.label}</span> <span className="font-mono text-muted-foreground">{fmt(p.size)} B</span>
          </li>
        ))}
      </ul>
    )
  return (
    <ul className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
      {parts.map((p, i) => (
        <li key={i} className={cn("flex gap-2 transition-opacity", hover != null && hover !== i && "opacity-40")} onMouseEnter={() => onHover?.(i)} onMouseLeave={() => onHover?.(null)}>
          <span className={cn("mt-1 size-2 shrink-0 rounded-full", TONES[p.tone].dot)} />
          <span>
            <span className="font-medium">{p.label}</span> <span className="font-mono text-muted-foreground">{fmt(p.size)} B</span>
            {p.note && <span className="text-muted-foreground"> · {p.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

export type LeafState = "this" | "mine" | "chain" | "reserved" | "next" | "free"
export const LEAF_FILL: Record<LeafState, string> = {
  this: "fill-fuchsia-500 stroke-fuchsia-700 dark:stroke-fuchsia-300",
  mine: "fill-fuchsia-500 stroke-fuchsia-700 dark:stroke-fuchsia-300",
  chain: "fill-fuchsia-500/50 stroke-transparent",
  reserved: "fill-fuchsia-300/30 stroke-fuchsia-400/60 [stroke-dasharray:2_2]",
  next: "fill-emerald-500 stroke-emerald-700 dark:stroke-emerald-300",
  free: "fill-muted stroke-border",
}
export const LEAF_LABEL: Record<LeafState, string> = { this: "used by this transaction", mine: "used by this address", chain: "used on chain (another address)", reserved: "reserved, not seen on chain", next: "next to use", free: "free" }

/** The comb: a spine of inner nodes from sf_root, key #c hanging off spine node c (#63 and #64 both off node 63). */
export function Comb({ state, selected, onSelect }: { state: (c: number) => LeafState; selected: number; onSelect: (c: number) => void }) {
  const STEP = 14
  const X0 = 10
  const SPINE_Y = 14
  const LEAF_Y = 44
  const last = SHRINCS_STATEFUL - 1 // 64
  const x = (k: number) => X0 + k * STEP
  const parent = (c: number) => Math.min(c, last - 1)
  const onPath = (k: number) => k <= parent(selected)
  // siblings along the path: keys hanging off the spine above the picked one, and the spine (or key) beside it
  const sibling = (c: number) => (c < parent(selected) ? true : selected >= last - 1 ? c === (selected === last ? last - 1 : last) : false)
  return (
    <svg viewBox={`0 0 ${x(last) + X0} ${LEAF_Y + 32}`} className="min-w-[760px]" role="group" aria-label="SHRINCS stateful keys">
      {Array.from({ length: last - 1 }, (_, k) => (
        <line key={`s${k}`} x1={x(k)} y1={SPINE_Y} x2={x(k + 1)} y2={SPINE_Y} strokeWidth={onPath(k + 1) ? 2 : 1} className={onPath(k + 1) ? "stroke-indigo-500" : "stroke-border"} />
      ))}
      {Array.from({ length: SHRINCS_STATEFUL }, (_, c) => (
        <line key={`l${c}`} x1={x(parent(c))} y1={SPINE_Y} x2={x(c)} y2={LEAF_Y} strokeWidth={c === selected ? 2 : 1} className={c === selected ? "stroke-indigo-500" : "stroke-border"} />
      ))}
      {Array.from({ length: last }, (_, k) => (
        <circle key={`n${k}`} cx={x(k)} cy={SPINE_Y} r={k === 0 ? 4 : 2.5} className={onPath(k) ? "fill-indigo-500" : k === parent(selected) + 1 && selected < last - 1 ? "fill-amber-500" : "fill-muted-foreground/40"} />
      ))}
      {Array.from({ length: SHRINCS_STATEFUL }, (_, c) => {
        const st = state(c)
        return (
          <g
            key={`k${c}`}
            role="button"
            tabIndex={0}
            aria-label={`Key #${c}: ${LEAF_LABEL[st]}`}
            className="cursor-pointer outline-none"
            onClick={() => onSelect(c)}
            onMouseEnter={() => onSelect(c)}
            onFocus={() => onSelect(c)}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect(c)}
          >
            <title>{`#${c} · ${fmt(signatureParts(SHRINCS_STRUCTURE, c).parts.reduce((n, [, s]) => n + s, 0))} B · ${LEAF_LABEL[st]}`}</title>
            <rect x={x(c) - 5} y={LEAF_Y} width={10} height={16} rx={2.5} strokeWidth={1.5} className={cn(LEAF_FILL[st], c === selected && "stroke-indigo-500 dark:stroke-indigo-300", st === "next" && "motion-safe:animate-pulse")} />
            {sibling(c) && <circle cx={x(c)} cy={LEAF_Y - 4} r={1.8} className="fill-amber-500" />}
          </g>
        )
      })}
      {[selected, ...(selected > 2 ? [0] : []), ...(selected < last - 2 ? [last] : [])].map((c) => (
        <text key={`t${c}`} x={x(c)} y={LEAF_Y + 28} textAnchor="middle" className={cn("font-mono text-[9px]", c === selected ? "fill-foreground font-semibold" : "fill-muted-foreground")}>
          #{c}
        </text>
      ))}
    </svg>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// The Merkle tree of a two-leaf P2MR output: output → root → leaves, the picked leaf's proof path highlighted

/** A leaf as the diagram shows it. No `preimage`: only its hash is known (the chain never saw its script). */
export type MerkleLeaf = { hash: Uint8Array; title: string; pq?: boolean; detail?: string; preimage?: string; status: string }
export type Check = { label: string; ok: boolean | undefined }

/** "c2 ‖ 33 ‖ 3101…ac": a leaf hash's preimage, shortened */
export const leafPreimage = (version: number, script: Uint8Array) =>
  `${version.toString(16)} ‖ ${script.length.toString(16).padStart(2, "0")} ‖ ${bytesToHex(script.slice(0, 4))}…${bytesToHex(script.slice(-2))}`

export function MerkleDiagram({ root, address, leaves, selected, onSelect }: { root: Uint8Array; address?: string; leaves: [MerkleLeaf] | [MerkleLeaf, MerkleLeaf]; selected: 0 | 1; onSelect?: (i: 0 | 1) => void }) {
  const [a, b] = leaves
  const first = b ? a.hash.findIndex((x, j) => x !== b.hash[j]) : -1
  const zeroFirst = first < 0 || a.hash[first] < b!.hash[first]
  const pathStroke = leaves[selected]!.pq ? "stroke-emerald-500" : "stroke-amber-500"
  const LEAF_X = b ? [20, 540] : [280]
  const LEAF_W = 400
  return (
    <div className="overflow-x-auto">
      <svg viewBox="0 0 960 400" className="min-w-[640px]" role="group" aria-label="P2MR Merkle tree">
        <path d="M480 84 V126" strokeWidth={3} className={cn("fill-none", pathStroke)} />
        {leaves.map((_, i) => {
          const x = LEAF_X[i] + LEAF_W / 2
          const on = i === selected
          return <path key={i} d={`M480 222 C480 250, ${x} 240, ${x} 272`} strokeWidth={on ? 3 : 1.5} strokeDasharray={on ? undefined : "5 4"} className={cn("fill-none", on ? pathStroke : "stroke-muted-foreground/50")} />
        })}
        {b && leaves.map((_, i) => (
          <text key={i} x={LEAF_X[i] + 16} y={264} className="fill-muted-foreground text-[11px]">
            {(i === 0) === zeroFirst ? "smaller hash: goes 1st" : "larger hash: goes 2nd"}
          </text>
        ))}

        <rect x={300} y={8} width={360} height={76} rx={12} className="fill-indigo-500/10 stroke-indigo-500/50" />
        <text x={480} y={30} textAnchor="middle" className="fill-indigo-600 text-[11px] font-semibold tracking-wider uppercase dark:fill-indigo-300">
          Output · scriptPubKey · 34 B
        </text>
        <text x={480} y={52} textAnchor="middle" className="fill-foreground font-mono text-[12px]">
          52 20 {shorten(bytesToHex(root), 10)}
        </text>
        {address && (
          <text x={480} y={72} textAnchor="middle" className="fill-muted-foreground font-mono text-[11px]">
            {shorten(address, 14)}
          </text>
        )}

        <rect x={260} y={126} width={440} height={96} rx={12} strokeWidth={2} className={cn("fill-card", pathStroke)} />
        <text x={480} y={148} textAnchor="middle" className="fill-muted-foreground text-[11px] font-semibold tracking-wider uppercase">
          Merkle root · {b ? "TapBranch" : "the only leaf's hash"}
        </text>
        {hexLines(root).map((line, i) => (
          <text key={i} x={480} y={170 + i * 16} textAnchor="middle" className="fill-indigo-600 font-mono text-[12px] dark:fill-indigo-400">
            {line}
          </text>
        ))}
        <text x={480} y={212} textAnchor="middle" className="fill-muted-foreground font-mono text-[11px]">
          {b ? `SHA256(B ‖ B ‖ ${zeroFirst ? "h₁ ‖ h₂" : "h₂ ‖ h₁"}), B = SHA256("TapBranch")` : "root = h₁: a tree of one leaf has no branch"}
        </text>

        {leaves.map((l, i) => {
          const x = LEAF_X[i]
          const on = i === selected
          const tone = l.preimage === undefined ? "muted" : l.pq ? "pq" : "ecc"
          const stroke = { pq: "stroke-emerald-500", ecc: "stroke-amber-500", muted: "stroke-muted-foreground/60" }[tone]
          const hashFill = { pq: "fill-emerald-700 dark:fill-emerald-300", ecc: "fill-amber-700 dark:fill-amber-300", muted: "fill-muted-foreground" }[tone]
          const pick = () => onSelect?.(i as 0 | 1)
          return (
            <g
              key={i}
              {...(onSelect && { role: "button", tabIndex: 0, "aria-pressed": on, "aria-label": `${l.title}: show its proof path`, onClick: pick, onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && pick() })}
              className={cn(onSelect && "cursor-pointer", "outline-none")}
            >
              <rect x={x} y={272} width={LEAF_W} height={120} rx={12} strokeWidth={on ? 2.5 : 1.5} strokeDasharray={on ? undefined : "6 4"} className={cn(on ? "fill-card" : "fill-muted/40", on ? stroke : "stroke-muted-foreground/50")} />
              <text x={x + 16} y={294} className="fill-foreground text-[12px] font-semibold">
                {i ? "h₂" : "h₁"} · {l.title}
              </text>
              <text x={x + LEAF_W - 16} y={294} textAnchor="end" className={cn("text-[11px] font-medium", on ? (l.pq ? "fill-emerald-600 dark:fill-emerald-400" : "fill-amber-600 dark:fill-amber-400") : "fill-muted-foreground")}>
                {l.status}
              </text>
              {hexLines(l.hash).map((line, k) => (
                <text key={k} x={x + 16} y={318 + k * 16} className={cn("font-mono text-[12px]", hashFill)}>
                  {line}
                </text>
              ))}
              <text x={x + 16} y={360} className="fill-muted-foreground text-[11px]">
                {l.detail ?? "script never revealed: only this hash is public"}
              </text>
              <text x={x + 16} y={378} className="fill-muted-foreground font-mono text-[11px]">
                {l.preimage ? `preimage: ${l.preimage}` : "preimage: unknown"}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** A row of recomputed checks: ✓ / ✗ (undefined: couldn't be checked, shown as —) */
export function Checks({ title, checks }: { title: string; checks: Check[] }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-muted/30 p-3 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
      <span className="font-medium">{title}</span>
      {checks.map((ch) => (
        <span key={ch.label} className={cn("inline-flex items-center gap-1 font-mono", ch.ok ? "text-emerald-700 dark:text-emerald-400" : ch.ok === false ? "text-destructive" : "text-muted-foreground")}>
          {ch.ok ? <CheckIcon className="size-3.5" /> : ch.ok === false ? <XIcon className="size-3.5" /> : "—"}
          {ch.label}
        </span>
      ))}
    </div>
  )
}

export const LEAF_HASH_NOTE = "Leaf hash = SHA256(T ‖ T ‖ version ‖ script length ‖ script) with T = SHA256(\"TapLeaf\"). The branch puts the smaller hash first, so the control block doesn't say which side the sibling is on."

// ---------------------------------------------------------------------------------------------------------------
// The wallet's SHRINCS key as the chain shows it: which stateful counters its spends used, and its stateless spends

export type ShrincsUsage = { counters: Map<number, string>; stateless: string[]; error?: string }

/** Every wallet tx's witnesses read for signatures by the SHRINCS key `shrincs` (hex); undefined while loading. */
export function useShrincsUsage(chain: Chain, s: Snapshot | undefined, shrincs: string | undefined): ShrincsUsage | undefined {
  const ids = shrincs ? [...new Set((s?.txs ?? []).map((t) => t.txid))].join(",") : ""
  const [state, setState] = useState<{ ids: string; data: ShrincsUsage } | null>(null)
  useEffect(() => {
    if (!ids || !shrincs) return
    let off = false
    // ponytail: rereads every wallet tx (SQLite-cached server side) when the list changes; a per-key index if wallets grow large
    ;(async () => {
      const list = ids.split(",")
      const hex: Record<string, string> = {}
      for (let i = 0; i < list.length; i += 200) Object.assign(hex, await api<Record<string, string>>("/api/rawtx", { chain, txids: list.slice(i, i + 200) }))
      const data: ShrincsUsage = { counters: new Map(), stateless: [] }
      for (const [txid, raw] of Object.entries(hex)) {
        const tx = parseTxHex(raw)
        for (let i = 0; i < tx.inputsLength; i++) {
          const w = readP2mrWitness(tx.getInput(i).finalScriptWitness)
          if (!w?.keys.shrincs || bytesToHex(w.keys.shrincs) !== shrincs || w.counter === undefined) continue
          if (w.counter === null) data.stateless.push(txid)
          else data.counters.set(w.counter, txid)
        }
      }
      if (!off) setState({ ids, data })
    })().catch((e: Error) => !off && setState({ ids, data: { counters: new Map(), stateless: [], error: e.message } }))
    return () => {
      off = true
    }
  }, [ids, chain, shrincs])
  if (!ids) return { counters: new Map(), stateless: [] }
  return state?.ids === ids ? state.data : undefined
}

// ---------------------------------------------------------------------------------------------------------------
// What each wallet kind puts in its leaves, and an address's Merkle tree with every leaf known

export type LeafSide = "ecc" | "pqc"
/** tripwire: the badge, when SHRINCSNET's Tripwire can disable this leaf (0xc4) */
export type LeafCopy = { title: string; alg: string; pq: boolean; tripwire?: string; note: string }
export const SCHEME_COPY: Record<P2mrScheme, { tagline: string; ecc?: LeafCopy; pqc: LeafCopy }> = {
  double: {
    tagline: "Double protection: everyday spends carry a secp256k1 and a P-521 signature, and the fallback leaf adds SHRINCS to both. Both leaves are Hashstone tapscript (0xc0).",
    ecc: { title: "Everyday leaf", alg: "secp256k1 + P-521", pq: false, note: "Both keys must sign, so forging takes breaking both curves. P-521 is a much larger curve, but still not post-quantum." },
    pqc: { title: "SHRINCS leaf", alg: "secp256k1 + P-521 + SHRINCS", pq: true, note: "The fallback: all three keys must sign. SHRINCS is hash-based, so this path holds even if both curves are broken." },
  },
  always: {
    tagline: "Always SHRINCS: the address has a single leaf, and every spend carries a secp256k1, a P-521 and a SHRINCS signature.",
    pqc: { title: "SHRINCS leaf", alg: "secp256k1 + P-521 + SHRINCS", pq: true, note: "The only way to spend: all three keys must sign. There's no cheaper path a quantum computer could go for, so leaked public keys don't put the coins at risk." },
  },
  tapscript: {
    tagline: "Lowest fee: secp256k1 for everyday spends, and SHRINCS through OP_CHECKSHRINCS as the fallback. Both leaves are Hashstone tapscript (0xc0).",
    ecc: { title: "Everyday leaf", alg: "Schnorr · secp256k1", pq: false, note: "The same key type as Taproot today: cheap, but a quantum computer that sees this key can forge its signatures." },
    pqc: { title: "SHRINCS leaf", alg: "OP_CHECKSHRINCS", pq: true, note: "OP_CHECKSHRINCS (0xd2) checks a SHRINCS signature inside a plain tapscript leaf. Every address of this wallet shares this leaf: they differ only in the ECC leaf." },
  },
  waystone: {
    tagline:
      "Waystone is the Delving proposal revised and renamed, and it drops the Tripwire: P-521 alone, SHRINCS alone, or a hybrid where SHRINCS also signs the P-521 signature, so a hybrid spend holds if either one breaks. SHRINCSNET doesn't run Waystone itself: this wallet maps it onto SHRINCSNET's leaves.",
    ecc: {
      title: "P-521 leaf",
      alg: "Schnorr · P-521",
      pq: false,
      tripwire: "SHRINCSNET Tripwire",
      note: "Waystone allows a P-521 key on its own, with no Tripwire. SHRINCSNET has no P-521-only key type in 0xc2, so this path is its 0xc4 leaf, which SHRINCSNET's Tripwire would disable. The hybrid leaf never depends on it.",
    },
    pqc: { title: "Hybrid leaf", alg: "OP_CHECKSIG · key type 0x03", pq: true, note: "SHRINCSNET's key type 0x03, SHRINCS + P-521 (Waystone hasn't fixed its bytes yet). SHRINCS signs the message together with the P-521 signature, so neither can be swapped for another." },
  },
}

/** `children`: below the diagram, about the picked leaf */
export function MerkleCard({ scheme, tree, address, side, onSide, children }: { scheme: P2mrScheme; tree: P2mrTree; address: string; side: LeafSide; onSide: (s: LeafSide) => void; children?: React.ReactNode }) {
  const root = tree.script.slice(2)
  const { ecc } = tree
  const h = { ecc: ecc && leafHash(ecc), pqc: leafHash(tree.pqc) }
  const shown = side === "ecc" && ecc ? ecc : tree.pqc
  const sibling = shown.control.slice(1)
  const [mine, other] = shown === ecc ? ["h₁", "h₂"] : ["h₂", "h₁"]
  const checks = ecc
    ? [
        { label: `TapLeaf(0x${shown.version.toString(16)}, script) = ${mine}`, ok: true },
        { label: `sibling in control block = ${other}`, ok: eq(sibling, shown === ecc ? h.pqc : h.ecc!) },
        { label: "TapBranch(h₁, h₂) = output root", ok: eq(tapBranch(leafHash(shown), sibling), root) },
      ]
    : [{ label: `TapLeaf(0x${shown.version.toString(16)}, script) = output root`, ok: eq(h.pqc, root) }]
  const leaf = (l: LeafSide): MerkleLeaf => {
    const c = SCHEME_COPY[scheme][l]!
    const { version, script } = tree[l]!
    return {
      hash: h[l]!,
      title: c.title,
      pq: c.pq,
      detail: `TapLeaf · version 0x${version.toString(16)} · script ${script.length} B · ${c.alg}`,
      preimage: leafPreimage(version, script),
      status: l === side ? "this path reveals it" : "stays hidden · its hash goes in the control block",
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Merkle tree</CardTitle>
        <CardDescription>
          On chain this address is only a 32-byte root. {ecc ? "Each leaf is one way to spend; click a leaf to follow its path up to the root." : "It has one leaf, the only way to spend, and the root is that leaf's hash."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <MerkleDiagram root={root} address={address} leaves={ecc ? [leaf("ecc"), leaf("pqc")] : [leaf("pqc")]} selected={shown === ecc || !ecc ? 0 : 1} onSelect={ecc && ((i) => onSide(i ? "pqc" : "ecc"))} />
        <Checks title="Proof check, recomputed here:" checks={checks} />
        <div className="flex flex-col gap-2">
          <Explain label="Why a tree, and not just a key?">
            A Taproot address shows a public key on chain from the day it&apos;s funded: exactly what a quantum computer needs. P2MR drops that key path. The chain sees only <Code>OP_2 &lt;root&gt;</Code>; a spend reveals one
            leaf{ecc ? " and its sibling's hash, enough to rebuild the root, and the other leaf stays hidden" : ", whose hash is the root"}.
          </Explain>
          <Explain label="How are these hashes made?">{LEAF_HASH_NOTE}</Explain>
        </div>
        {children}
      </CardContent>
    </Card>
  )
}
