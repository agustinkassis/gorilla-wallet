"use client"
// The drawings of "How your addresses are made". They all draw real bytes: the example's before the account key, the
// wallet's own after it.

import { LockIcon, LockOpenIcon, Maximize2Icon } from "lucide-react"
import { bytesToHex } from "@noble/hashes/utils.js"
import { DialogTrigger } from "@/components/ui/dialog"
import { TONES, type Tone } from "@/components/p2mr-ui"
import { cn } from "@/lib/utils"
import type { Alg } from "@/lib/p2mr"
import type { AddressTrace, PathLevel } from "@/lib/derivation"

/** One square per byte, darker for higher values: the same data always draws the same picture. */
export function ByteGrid({ bytes, tone, columns = 16, className }: { bytes: Uint8Array; tone: Tone; columns?: number; className?: string }) {
  return (
    <div role="img" aria-label={`${bytes.length} bytes drawn as squares`} className={cn("grid w-full gap-0.5", className)} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {Array.from(bytes, (b, i) => (
        <span key={i} title={`byte ${i + 1}: ${b.toString(16).padStart(2, "0")}`} className={cn("aspect-square max-h-6 min-w-0 rounded-[3px]", TONES[tone].bar)} style={{ opacity: 0.12 + (0.88 * b) / 255 }} />
      ))}
    </div>
  )
}

/** Named bytes: the picture, and the hex under it */
export function DataBlock({ label, note, bytes, tone, columns, hex = true }: { label: string; note?: React.ReactNode; bytes: Uint8Array; tone: Tone; columns?: number; hex?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border bg-background/50 p-3">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium">{label}</span>
        <span className="shrink-0 font-mono text-muted-foreground">{bytes.length} bytes</span>
      </div>
      <ByteGrid bytes={bytes} tone={tone} columns={columns} />
      {hex && <code className={cn("font-mono text-[11px] leading-relaxed break-all", TONES[tone].text)}>{bytesToHex(bytes)}</code>}
      {note && <p className="text-xs leading-relaxed text-muted-foreground">{note}</p>}
    </div>
  )
}

/** "goes through this function": the label between two blocks, or, inside a Dialog, the button that opens it */
export function Funnel({ children, oneWay = true, opens = false }: { children: React.ReactNode; oneWay?: boolean; opens?: boolean }) {
  return (
    <div className="flex flex-col items-center">
      <span className="h-3 w-px bg-border" />
      {opens ? (
        <DialogTrigger className="flex cursor-pointer items-center gap-2 rounded-full border border-primary/50 bg-primary/10 px-3 py-1 font-mono text-[11px] transition-colors hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          {children}
          <span className="flex items-center gap-1 font-sans font-medium">
            <Maximize2Icon className="size-3" aria-hidden /> See inside
          </span>
        </DialogTrigger>
      ) : (
        <span className="rounded-full border bg-card px-3 py-1 text-center font-mono text-[11px]" title={oneWay ? "One way: the result doesn't lead back to what went in" : undefined}>
          {children}
        </span>
      )}
      <svg viewBox="0 0 10 14" className="h-3.5 w-2.5 text-muted-foreground" aria-hidden>
        <path d="M5 0V11M1 7.5 5 12l4-4.5" fill="none" stroke="currentColor" strokeWidth={1.2} />
      </svg>
    </div>
  )
}

const Written = ({ rows }: { rows: [string, string][] }) => (
  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
    {rows.map(([name, value]) => (
      <div key={name} className="contents">
        <dt className="text-muted-foreground">{name}</dt>
        <dd className="font-mono font-medium break-all">{value}</dd>
      </div>
    ))}
  </dl>
)

/** The words as cards, the picked one's number, all the bits in a row, and the whole number they write */
export function Words({ words, entropy, checksumBits, picked, onPick }: { words: { word: string; index: number; bits: string }[]; entropy: Uint8Array; checksumBits: number; picked: number; onPick: (i: number) => void }) {
  const total = words.length * 11
  return (
    <div className="flex flex-col gap-3">
      <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {words.map((w, i) => (
          <li key={i}>
            <button
              type="button"
              aria-pressed={i === picked}
              onClick={() => onPick(i)}
              onMouseEnter={() => onPick(i)}
              className={cn(
                "flex w-full items-baseline gap-1.5 rounded-lg border bg-background/60 px-2 py-1.5 text-left font-mono text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                i === picked && "border-primary bg-primary/10",
              )}
            >
              <span className="w-4 shrink-0 text-right text-[10px] text-muted-foreground">{i + 1}</span>
              <span className="truncate font-medium">{w.word}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="flex flex-col gap-2 rounded-xl border bg-background/50 px-3 py-2.5 text-xs" aria-live="polite">
        <p>
          <span className="font-mono font-medium">{words[picked].word}</span> as a number: its place on the list, counting from 0
        </p>
        <Written
          rows={[
            ["Decimal", String(words[picked].index)],
            ["Hex", `0x${words[picked].index.toString(16).padStart(3, "0")}`],
            ["Binary", words[picked].bits],
          ]}
        />
      </div>
      <div aria-hidden className="grid gap-px" style={{ gridTemplateColumns: "repeat(44, minmax(0, 1fr))" }}>
        {words.flatMap((w, i) =>
          Array.from(w.bits, (bit, j) => {
            const check = i * 11 + j >= total - checksumBits
            return (
              <span
                key={`${i}-${j}`}
                className={cn("h-3 rounded-[2px] transition-opacity sm:h-3.5", check ? "bg-emerald-500" : "bg-amber-500", i !== picked && "opacity-60")}
                style={bit === "0" ? { opacity: i === picked ? 0.35 : 0.15 } : undefined}
              />
            )
          }),
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-amber-500" /> {total - checksumBits} random bits
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-emerald-500" /> {checksumBits} checksum bits
        </span>
      </div>
      <div className="flex flex-col gap-2 rounded-xl border bg-background/50 px-3 py-2.5 text-xs">
        <p>The whole random number, without the checksum</p>
        <Written
          rows={[
            ["Decimal", BigInt(`0x${bytesToHex(entropy)}`).toString()],
            ["Hex", `0x${bytesToHex(entropy)}`],
          ]}
        />
      </div>
    </div>
  )
}

/** The account path as a staircase down from the master key */
export function PathStairs({ levels }: { levels: PathLevel[] }) {
  return (
    <ol className="flex flex-col gap-1.5">
      <li className="flex items-center gap-3 rounded-lg border bg-background/50 px-3 py-2">
        <span className="w-10 font-mono text-sm font-semibold">m</span>
        <span className="text-xs text-muted-foreground">Your master key</span>
      </li>
      {levels.map((l, i) => {
        const hard = l.segment.endsWith("'")
        return (
          <li key={i} className="flex items-center gap-3 rounded-lg border bg-background/50 px-3 py-2" style={{ marginLeft: `${Math.min(i + 1, 5) * 0.9}rem` }}>
            <span className="w-10 shrink-0 font-mono text-sm font-semibold">{l.segment}</span>
            <span className="min-w-0 flex-1 text-xs">
              <span className="font-medium">{l.name}</span> <span className="text-muted-foreground">· {l.meaning}</span>
            </span>
            {hard ? <LockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-label="hardened" /> : <LockOpenIcon className="size-3.5 shrink-0 text-muted-foreground" aria-label="not hardened" />}
          </li>
        )
      })}
    </ol>
  )
}

/** The account key's two branches and ten of the picked one's keys; pick any */
export function KeyTree({ change, index, onChange, onIndex }: { change: 0 | 1; index: number; onChange: (c: 0 | 1) => void; onIndex: (i: number) => void }) {
  const start = Math.floor(index / 10) * 10
  const X = (i: number) => 42 + i * 64
  const branchX = [200, 460]
  const press = (f: () => void) => (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return
    e.preventDefault()
    f()
  }
  const focus = "cursor-pointer outline-none [&:focus-visible>rect]:stroke-ring [&:focus-visible>rect]:[stroke-width:3]"
  return (
    <div className="overflow-x-auto">
      <svg viewBox="0 0 660 236" className="mx-auto w-full max-w-3xl min-w-[560px]" role="group" aria-label="Keys derived from the account key">
        {([0, 1] as const).map((c) => (
          <path key={c} d={`M330 46 C330 72, ${branchX[c]} 58, ${branchX[c]} 84`} strokeWidth={c === change ? 2.5 : 1.5} className={cn("fill-none", c === change ? "stroke-primary" : "stroke-border")} />
        ))}
        {Array.from({ length: 10 }, (_, i) => {
          const on = start + i === index
          return <path key={i} d={`M${branchX[change]} 122 C${branchX[change]} 156, ${X(i)} 140, ${X(i)} 172`} strokeWidth={on ? 2.5 : 1} className={cn("fill-none", on ? "stroke-primary" : "stroke-border")} />
        })}
        <rect x={250} y={8} width={160} height={38} rx={10} className="fill-indigo-500/15 stroke-indigo-500/50" />
        <text x={330} y={32} textAnchor="middle" className="fill-foreground text-[13px] font-medium">
          Account key
        </text>
        {([0, 1] as const).map((c) => (
          <g key={c} role="button" tabIndex={0} aria-pressed={c === change} aria-label={c ? "Change branch" : "Receive branch"} onClick={() => onChange(c)} onKeyDown={press(() => onChange(c))} className={focus}>
            <rect x={branchX[c] - 75} y={84} width={150} height={38} rx={10} strokeWidth={1.5} className={c === change ? "fill-primary/15 stroke-primary" : "fill-card stroke-border"} />
            <text x={branchX[c]} y={108} textAnchor="middle" className={cn("text-[13px]", c === change ? "fill-foreground font-medium" : "fill-muted-foreground")}>
              {c} · {c ? "Change" : "Receive"}
            </text>
          </g>
        ))}
        {Array.from({ length: 10 }, (_, i) => {
          const n = start + i
          const on = n === index
          return (
            <g key={n} role="button" tabIndex={0} aria-pressed={on} aria-label={`Key number ${n}`} onClick={() => onIndex(n)} onKeyDown={press(() => onIndex(n))} className={focus}>
              <rect x={X(i) - 24} y={172} width={48} height={44} rx={10} strokeWidth={1.5} className={on ? "fill-primary stroke-primary" : "fill-card stroke-border"} />
              <text x={X(i)} y={199} textAnchor="middle" className={cn("font-mono text-[14px]", on ? "fill-primary-foreground font-semibold" : "fill-foreground")}>
                {n}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

const BRICKS: Record<Alg, { name: string; face: string; side: string }> = {
  secp256k1: { name: "secp256k1", face: "fill-amber-400", side: "fill-amber-500" },
  p521: { name: "P-521", face: "fill-sky-400", side: "fill-sky-500" },
  shrincs: { name: "SHRINCS", face: "fill-fuchsia-400", side: "fill-fuchsia-500" },
}
/** Keys as toy bricks, first at the bottom: a leaf needs every brick in its stack to sign */
export function Bricks({ algs, className }: { algs: Alg[]; className?: string }) {
  const H = 34
  const height = algs.length * H + 10
  return (
    <svg viewBox={`0 0 132 ${height}`} className={cn("w-32", className)} role="img" aria-label={algs.map((a) => BRICKS[a].name).join(" + ")}>
      {algs.map((alg, i) => {
        const y = height - (i + 1) * H
        const b = BRICKS[alg]
        return (
          <g key={alg}>
            {[16, 44, 72, 100].map((x) => (
              <rect key={x} x={x} y={y - 7} width={16} height={9} rx={3} className={b.side} />
            ))}
            <rect x={2} y={y} width={128} height={H - 1} rx={4} className={b.face} />
            <rect x={2} y={y + H - 7} width={128} height={6} rx={3} className={b.side} />
            <text x={66} y={y + 19} textAnchor="middle" className="fill-zinc-950 text-[13px] font-semibold">
              {b.name}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

const ADDRESS_PARTS = [
  { key: "hrp", tone: "ecc", label: "Network" },
  { key: "separator", tone: "op", label: "Separator" },
  { key: "version", tone: "type", label: "Version" },
  { key: "program", tone: "hash", label: "Your lock" },
  { key: "checksum", tone: "sf", label: "Checksum" },
] as const satisfies readonly { key: keyof AddressTrace["parts"]; tone: Tone; label: string }[]

/** An address with each part in its color */
export const ColoredAddress = ({ parts, className }: { parts: AddressTrace["parts"]; className?: string }) => (
  <span className={cn("font-mono break-all", className)}>
    {ADDRESS_PARTS.map((p) => (
      <span key={p.key} className={TONES[p.tone].text}>
        {parts[p.key]}
      </span>
    ))}
  </span>
)

/** The address taken apart: every piece and what it says */
export function AddressAnatomy({ trace, notes }: { trace: AddressTrace; notes: Record<keyof AddressTrace["parts"], string> }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border bg-background/60 p-4 text-center text-base leading-relaxed font-medium sm:text-xl">
        <ColoredAddress parts={trace.parts} />
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        {ADDRESS_PARTS.map((p) => (
          <div key={p.key} className={cn("flex gap-3 rounded-xl border bg-background/50 p-3", (p.key === "hrp" || p.key === "program" || p.key === "checksum") && "sm:col-span-2")}>
            <span className={cn("mt-1.5 size-2.5 shrink-0 rounded-full", TONES[p.tone].dot)} />
            <div className="min-w-0 text-xs leading-relaxed">
              <dt className="font-medium">
                {p.label} <code className={cn("ml-1 font-mono break-all", TONES[p.tone].text)}>{trace.parts[p.key]}</code>
              </dt>
              <dd className="mt-0.5 text-muted-foreground">{notes[p.key]}</dd>
            </div>
          </div>
        ))}
      </dl>
    </div>
  )
}

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
/** The first five bytes of the program cut into groups of five bits, each one a letter of the address */
export function Regroup({ program }: { program: Uint8Array }) {
  const bits = Array.from(program.slice(0, 5), (b) => b.toString(2).padStart(8, "0")).join("")
  return (
    <div className="overflow-x-auto">
      <div className="flex min-w-[520px] flex-col gap-1.5 font-mono text-[11px]">
        <div className="grid grid-cols-5 gap-1">
          {Array.from(program.slice(0, 5), (b, i) => (
            <span key={i} className="rounded-md bg-muted py-1 text-center">
              {b.toString(16).padStart(2, "0")}
            </span>
          ))}
        </div>
        <div className="grid py-0.5 text-center text-muted-foreground" style={{ gridTemplateColumns: "repeat(40, minmax(0, 1fr))" }}>
          {Array.from(bits, (b, i) => (
            <span key={i} className={cn(Math.floor(i / 5) % 2 ? "text-indigo-600 dark:text-indigo-400" : "text-foreground")}>
              {b}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-8 gap-1">
          {Array.from({ length: 8 }, (_, i) => {
            const n = parseInt(bits.slice(i * 5, i * 5 + 5), 2)
            return (
              <span key={i} className="rounded-md bg-indigo-500/10 py-1 text-center">
                <span className="text-muted-foreground">{n} → </span>
                <span className="font-semibold text-indigo-600 dark:text-indigo-400">{CHARSET[n]}</span>
              </span>
            )
          })}
        </div>
      </div>
    </div>
  )
}
