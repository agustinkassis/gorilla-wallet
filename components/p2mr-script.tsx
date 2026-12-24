"use client"
// Scripts read as opcodes, a leaf script run on its stack, and a transaction laid out field by field: the same
// views for a transaction about to be signed (Send) and one read back from the chain.

import Link from "next/link"
import { Fragment, useEffect, useState } from "react"
import { AlertTriangleIcon, CheckIcon, ChevronRightIcon, EyeIcon, EyeOffIcon, MinusIcon, ShieldAlertIcon, ShieldCheckIcon, XIcon } from "lucide-react"
import { bytesToHex } from "@noble/hashes/utils.js"
import { Transaction } from "@scure/btc-signer"
import { Badge } from "@/components/ui/badge"
import { Bytes, Code, Explain, Legend, Reveal, SCHEME_COPY, SHRINCS_KEY, SizeBar, TONES, eq, fmt, shrincsParts, type LeafSide, type Part, type Tone } from "@/components/p2mr-ui"
import { shorten } from "@/components/site-header"
import { UnitLabel, useUnit } from "@/components/units"
import { SHRINCS_STATEFUL, p2mrWitnessParts, readP2mrWitness, sighashTx, verifyP2mrWitness, type P2mrMode, type P2mrScheme, type P2mrTree } from "@/lib/p2mr"
import { parseTxHex } from "@/lib/tx"
import { cn } from "@/lib/utils"
import { formatAmount, type Chain } from "@/lib/wallet"

// ---------------------------------------------------------------------------------------------------------------
// Disassembly

type Where = "output" | "leaf"
export type Token = { bytes: Uint8Array; name: string; note: string; tone: Tone; data?: boolean; parts?: Part[] }

const P521_KEY: Part = { label: "P-521 key", size: 66, tone: "ecc", note: "x-only, this address's own" }
const KEY_TYPE = (b: number, what: string): Part => ({ label: `0x0${b}`, size: 1, tone: "type", note: `key type: ${what}` })

const CHECKSIG: Record<number, string> = {
  0xc0: "pop the key and the signature, check a Schnorr signature on the key's curve (32 bytes: secp256k1, 66: P-521), push 1 if it's valid",
  0xc4: "pop the key and the signature, check a Schnorr signature on the P-521 curve, push 1 if it's valid",
  0xc2: "pop the key and the signature, read the key's first byte to pick the algorithm (0x01 SHRINCS, 0x03 SHRINCS + P-521), push 1 if it's valid",
}
const OPS: Record<number, [name: string, note: string]> = {
  0x6a: ["OP_RETURN", "provably unspendable: what follows is data, not a lock"],
  0x76: ["OP_DUP", "duplicate the top item"],
  0x87: ["OP_EQUAL", "push 1 if the two top items are equal"],
  0x88: ["OP_EQUALVERIFY", "fail unless the two top items are equal"],
  0xa9: ["OP_HASH160", "replace the top item with RIPEMD160(SHA256(item))"],
  0xad: ["OP_CHECKSIGVERIFY", "pop the key and the signature, check it as OP_CHECKSIG does, fail if it's invalid"],
  0xba: ["OP_CHECKSIGADD", "check a signature and add the result to a counter"],
  0xd2: ["OP_CHECKSHRINCS", "Hashstone's opcode: pop the 48-byte key and the signature, check the SHRINCS signature, push 1 if it's valid"],
}

function dataToken(d: Uint8Array, where: Where, lead: string): Token {
  const t = (name: string, note: string, tone: Tone, parts?: Part[]): Token => ({ bytes: d, name: `<${name}>`, note, tone, data: true, parts })
  if (where === "output") {
    if (lead === "OP_2" && d.length === 32) return t("merkle root", "the hash that commits to every leaf: all the chain stores about this address", "hash")
    if (lead === "OP_0" && d.length === 20) return t("public key hash", "HASH160 of a secp256k1 key (P2WPKH): not post-quantum once spent", "ecc")
    if (lead === "OP_0" && d.length === 32) return t("script hash", "SHA256 of a witness script (P2WSH)", "hash")
    if (lead === "OP_1" && d.length === 32) return t("taproot key", "a secp256k1 output key, public from the start", "ecc")
    return t("data", lead === "OP_RETURN" ? "carried by the transaction, never spendable" : `${d.length} bytes`, "sibling")
  }
  if (d.length === 32) return t("secp256k1 key", "this address's own x-only key (BIP 32 from the xpub)", "ecc")
  if (d.length === 66) return t("P-521 key", "this address's own key, a child of the wallet's P-521 account key", "ecc")
  if (d.length === 48) return t("SHRINCS key", "the wallet's one SHRINCS public key, the same in every address", "sf", SHRINCS_KEY)
  if (d.length === 49 && d[0] === 1) return t("0x01 ‖ SHRINCS key", "a key type byte, then the wallet's SHRINCS public key", "sf", [KEY_TYPE(1, "SHRINCS"), ...SHRINCS_KEY])
  if (d.length === 115 && d[0] === 3)
    return t("0x03 ‖ SHRINCS key ‖ P-521 key", "a key type byte, the wallet's SHRINCS key and this address's P-521 key: both must sign", "sf", [KEY_TYPE(3, "SHRINCS + P-521"), ...SHRINCS_KEY, P521_KEY])
  return t("data", `${d.length} bytes`, "sibling")
}

/** A script as opcodes and the data they push. `version`: the leaf version, which decides what OP_CHECKSIG checks. */
export function disasm(script: Uint8Array, where: Where, version?: number): Token[] {
  const out: Token[] = []
  for (let i = 0; i < script.length; ) {
    const b = script[i]
    const head = b >= 1 && b <= 0x4b ? 1 : b === 0x4c ? 2 : b === 0x4d ? 3 : 0
    if (head && i + head <= script.length) {
      const n = head === 1 ? b : head === 2 ? script[i + 1] : script[i + 1] | (script[i + 2] << 8)
      out.push({ bytes: script.slice(i, i + head), name: head === 1 ? `OP_PUSHBYTES_${n}` : head === 2 ? "OP_PUSHDATA1" : "OP_PUSHDATA2", note: `push the next ${n} bytes onto the stack`, tone: "op" })
      out.push(dataToken(script.slice(i + head, i + head + n), where, out[0].name))
      i += head + n
      continue
    }
    const first = i === 0 && where === "output"
    const op = (name: string, note: string, tone: Tone = "op"): Token => ({ bytes: script.slice(i, i + 1), name, note, tone })
    if (b === 0) out.push(op("OP_0", first ? "witness version 0: SegWit v0" : "push an empty value", "type"))
    else if (b >= 0x51 && b <= 0x60) {
      const n = b - 0x50
      out.push(op(`OP_${n}`, !first ? `push the number ${n}` : n === 2 ? "witness version 2: a P2MR output, pay to Merkle root" : n === 1 ? "witness version 1: Taproot" : `witness version ${n}`, "type"))
    } else if (b === 0xac) out.push(op("OP_CHECKSIG", CHECKSIG[version ?? 0] ?? "pop a key and a signature, push 1 if the signature is valid", "type"))
    else if (OPS[b]) out.push(op(OPS[b][0], OPS[b][1], b === 0xd2 ? "type" : "op"))
    else out.push(op(`OP_0x${b.toString(16).padStart(2, "0")}`, "not decoded here"))
    i++
  }
  return out
}

const ColoredHex = ({ bytes, parts, tone }: { bytes: Uint8Array; parts?: Part[]; tone: Tone }) => {
  if (!parts) return <span className={TONES[tone].text}>{bytesToHex(bytes)}</span>
  const starts = parts.map((_, i) => parts.slice(0, i).reduce((n, p) => n + p.size, 0))
  return parts.map((p, i) => (
    <span key={i} className={TONES[p.tone].text} title={`${p.label} · ${p.size} B`}>
      {bytesToHex(bytes.slice(starts[i], starts[i] + p.size))}
    </span>
  ))
}

/** A script as its assembly line and, opcode by opcode, what each one does */
export function ScriptView({ script, where, version, className }: { script: Uint8Array; where: Where; version?: number; className?: string }) {
  const tokens = disasm(script, where, version)
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <code className="block rounded-lg bg-background/60 px-2.5 py-2 font-mono text-xs leading-relaxed">
        {tokens.map((t, i) => (
          <span key={i} className={cn("mr-2 inline-block", t.data ? TONES[t.tone].text : t.tone === "type" ? "font-semibold text-foreground" : "text-foreground/80")}>
            {t.name}
          </span>
        ))}
      </code>
      <ol className="divide-y overflow-hidden rounded-lg border bg-background/40">
        {tokens.map((t, i) => (
          <li key={i} className="grid grid-cols-[3.75rem_1fr] items-baseline gap-x-3 gap-y-1 px-2.5 py-2 text-xs md:grid-cols-[3.75rem_11rem_1fr]">
            <code className="rounded bg-muted px-1 py-0.5 text-center font-mono text-[11px] text-muted-foreground">{t.data ? `${t.bytes.length} B` : bytesToHex(t.bytes).replace(/(..)(?=.)/g, "$1 ")}</code>
            <span className={cn("font-mono font-medium break-words", t.data ? TONES[t.tone].text : "text-foreground")}>{t.name}</span>
            <span className="col-span-2 text-muted-foreground md:col-span-1">{t.note}</span>
            {t.data && (
              <code className="col-span-full font-mono text-[11px] leading-relaxed break-all">
                <ColoredHex bytes={t.bytes} parts={t.parts} tone={t.tone} />
              </code>
            )}
            {t.parts && (
              <span className="col-span-full flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                {t.parts.map((p, k) => (
                  <span key={k} className="inline-flex items-center gap-1" title={p.note}>
                    <span className={cn("size-1.5 rounded-full", TONES[p.tone].dot)} />
                    {p.label} {p.size} B
                  </span>
                ))}
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// The leaf script run on its stack

type StackItem = { label: string; cls: string }
const ITEM = {
  sig: "border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-700 dark:text-fuchsia-300",
  key: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  yes: "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  no: "border-destructive/50 bg-destructive/10 text-destructive",
}

/** The signature a pushed key asks for, by the key's name in the disassembly */
const sigFor = (key: string) => `${key.includes("P-521") && key.includes("SHRINCS") ? "P-521 ‖ SHRINCS" : key.includes("SHRINCS") ? "SHRINCS" : key.replace(" key", "")} signature`

/** Step by step: the witness's signatures on the stack, the script's pushes, the checks. Null for scripts it can't run. */
export function StackRun({ script, version, ok }: { script: Uint8Array; version: number; ok?: boolean }) {
  const tokens = disasm(script, "leaf", version)
  // one signature per key, the first key's on top
  let stack: StackItem[] = tokens
    .filter((t) => t.data)
    .map((t) => ({ label: sigFor(t.name.slice(1, -1)), cls: ITEM.sig }))
    .reverse()
  const frames = [{ op: "Witness", note: stack.length > 1 ? "The signatures come in from the witness." : "The signature comes in from the witness.", stack }]
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    const next = tokens[i + 1]
    if (next?.data) {
      stack = [...stack, { label: next.name.slice(1, -1), cls: ITEM.key }]
      frames.push({ op: t.name, note: "The script pushes the public key on top.", stack })
      i++
    } else if (t.name === "OP_CHECKSIGVERIFY" && stack.length >= 2) {
      stack = stack.slice(0, -2)
      frames.push({ op: t.name, note: "Pops both and checks the signature. A wrong one stops the script here; a good one leaves nothing.", stack })
    } else if ((t.name === "OP_CHECKSIG" || t.name === "OP_CHECKSHRINCS") && stack.length >= 2) {
      stack = [...stack.slice(0, -2), ok === false ? { label: "0 · false", cls: ITEM.no } : { label: "1 · true", cls: ITEM.yes }]
      frames.push({ op: t.name, note: "Pops both, checks the signature against the key and the transaction's message, pushes the result.", stack })
    } else return null
  }
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex items-stretch gap-1.5 overflow-x-auto pb-1">
        {frames.map((f, i) => (
          <Fragment key={i}>
            {i > 0 && <ChevronRightIcon className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden />}
            <li className="flex min-w-40 flex-1 flex-col gap-2 rounded-lg border bg-background/40 p-2.5">
              <div className="flex items-center gap-2">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[10px] font-semibold">{i + 1}</span>
                <span className="font-mono text-xs font-medium">{f.op}</span>
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">{f.note}</p>
              <div className="mt-auto flex flex-col-reverse gap-1 rounded-md border border-dashed p-1.5">
                {f.stack.map((it, k) => (
                  <span key={k} className={cn("truncate rounded border px-1.5 py-0.5 text-center font-mono text-[11px]", it.cls)} title={it.label}>
                    {it.label}
                  </span>
                ))}
              </div>
            </li>
          </Fragment>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        The stack is drawn top first. {ok === false ? "The script ends with false: this spend is invalid." : "A script that ends with exactly one true value on the stack unlocks the coin."}
      </p>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Signature fields before signing, badges, checklists

/** The fields the signature will have, by wallet type, path and SHRINCS counter */
export function plannedSigParts(scheme: P2mrScheme, mode: P2mrMode, counter: number): Part[] {
  const size = p2mrWitnessParts(scheme, mode, counter)
  const hybrid = scheme === "waystone" && mode !== "ecc"
  const p521: Part[] = size.p521 ? [{ label: "P-521 signature", size: size.p521, tone: "ecc", note: hybrid ? "e = P521(m), made first" : "R ‖ s" }] : []
  return [
    ...(hybrid ? p521 : []),
    ...(size.shrincs ? shrincsParts(mode === "stateless" || counter >= SHRINCS_STATEFUL ? null : counter) : []),
    ...(hybrid ? [{ label: "hash type", size: 1, tone: "type" as Tone, note: "0x01, SIGHASH_ALL: mandatory in a 0xc2 leaf" }] : p521),
    ...(size.schnorr ? [{ label: "secp256k1 signature", size: size.schnorr, tone: "ecc" as Tone, note: "R.x ‖ s" }] : []),
  ]
}

export const PathBadge = ({ label, pq, className }: { label: string; pq: boolean; className?: string }) => (
  <Badge className={cn("h-auto max-w-full whitespace-normal", pq ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300", className)}>
    {pq ? <ShieldCheckIcon /> : <ShieldAlertIcon />}
    {label}
  </Badge>
)

export const controlParts = (control: Uint8Array, version: number, sibling = "the hidden side of the tree, as a hash only"): Part[] => [
  { label: `0x${control[0].toString(16)}`, size: 1, tone: "type", note: `leaf version 0x${version.toString(16)} with the low bit set (P2MR has no parity to carry)` },
  ...Array.from({ length: (control.length - 1) / 32 }, (_, k): Part => ({ label: (control.length - 1) / 32 > 1 ? `sibling hash ${k + 1}` : "sibling hash", size: 32, tone: "sibling", note: sibling })),
]

/** One leaf of an address: what it is, whether the chain has seen it, and its bytes on request. `revealed`: the txid, null if never. */
export function LeafDetail({ scheme, tree, side, revealed }: { scheme: P2mrScheme; tree: P2mrTree; side: LeafSide; revealed?: string | null }) {
  const c = SCHEME_COPY[scheme][side]
  const leaf = tree[side]
  const other = SCHEME_COPY[scheme][side === "ecc" ? "pqc" : "ecc"]
  if (!c || !leaf) return null
  return (
    <div className={cn("flex flex-col gap-3 rounded-xl border p-4", c.pq ? "border-emerald-500/30 bg-emerald-500/5" : "border-amber-500/30 bg-amber-500/5")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{c.title}</span>
        <span className="font-mono text-xs text-muted-foreground">{c.alg}</span>
        <PathBadge label={c.pq ? "Post-quantum" : "Quantum-vulnerable"} pq={c.pq} />
        {c.tripwire && <Badge variant="outline">{c.tripwire}</Badge>}
        {revealed !== undefined && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground sm:ml-auto" title={revealed ? `Revealed on chain in ${revealed}` : "Only its hash is in the root"}>
            {revealed ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />}
            {revealed ? "revealed on chain" : "never revealed"}
          </span>
        )}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{c.note}</p>
      <Reveal title="Leaf script, as opcodes" hint={`${leaf.script.length} B · leaf version 0x${leaf.version.toString(16)}`}>
        <ScriptView script={leaf.script} where="leaf" version={leaf.version} />
      </Reveal>
      <Reveal title="Control block" hint={`${leaf.control.length} B · sent with the script when spending`}>
        <Bytes bytes={leaf.control} parts={controlParts(leaf.control, leaf.version, `hash of the ${other?.title}: proves the path to the root without showing that leaf`)} />
      </Reveal>
    </div>
  )
}

export type CheckItem = { ok: boolean | "warn" | undefined; title: React.ReactNode; detail?: React.ReactNode }
/** Findings, one per card: passed, needs a look, failed, or couldn't be checked */
export function Checklist({ items, className }: { items: CheckItem[]; className?: string }) {
  return (
    <ul className={cn("grid gap-2 sm:grid-cols-2", className)}>
      {items.map((c, i) => (
        <li key={i} className="flex gap-2.5 rounded-xl border bg-card p-3">
          <span
            className={cn(
              "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full",
              c.ok === true ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : c.ok === "warn" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : c.ok === false ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground",
            )}
          >
            {c.ok === true ? <CheckIcon className="size-3.5" /> : c.ok === "warn" ? <AlertTriangleIcon className="size-3" /> : c.ok === false ? <XIcon className="size-3.5" /> : <MinusIcon className="size-3.5" />}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-medium">{c.title}</div>
            {c.detail && <div className="text-xs leading-relaxed text-muted-foreground">{c.detail}</div>}
          </div>
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// A transaction, field by field

export type AnatomyWitness = { label: string; pq: boolean; version: number; script: Uint8Array; control: Uint8Array; sigParts: Part[]; valid?: boolean }
export type AnatomyInput = {
  txid: string
  vout: number
  sequence: number
  /** scriptSig bytes (0: a segwit spend) */
  scriptSig?: number
  amount?: number
  address?: string
  /** "change #2", "not yours": whose coin */
  tag?: string
  /** the locking script it spends */
  spk?: Uint8Array
  witness?: AnatomyWitness
  /** serialized witness bytes of this input (item count and length prefixes included) */
  witnessBytes: number
  href?: string
  coinbase?: boolean
}
export type AnatomyOutput = { amount: number; script: Uint8Array; address?: string; tag?: string; href?: string }

const varint = (n: number) => (n < 0xfd ? 1 : 3)
const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => Math.floor(n / 256 ** i) % 256)
const hexLe = (n: number, bytes: number) => le(n, bytes).map((b) => b.toString(16).padStart(2, "0")).join("")
const sequenceNote = (s: number) => (s === 0xffffffff ? "final: can't be replaced" : s >= 0xfffffffe ? "final, lock time enforced" : s === 0xfffffffd ? "replaceable until it confirms (RBF)" : "replaceable (RBF)")

function Field({ name, size, witness, children }: { name: string; size: number; witness?: boolean; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-0.5 px-3 py-2 text-xs sm:grid-cols-[7.5rem_1fr_auto]">
      <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">{name}</span>
      <span className="order-last col-span-2 min-w-0 text-muted-foreground sm:order-none sm:col-span-1">{children}</span>
      <span className="font-mono text-muted-foreground tabular-nums" title={witness ? "witness bytes: weight 1 each" : "weight 4 each"}>
        {fmt(size)} B{witness ? "" : " ×4"}
      </span>
    </div>
  )
}

const Group = ({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-2">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <h4 className="text-sm font-medium">{title}</h4>
      <span className="text-xs text-muted-foreground">{sub}</span>
    </div>
    {children}
  </section>
)

/**
 * The transaction as it is serialized: version, inputs (and what each one unlocks with), outputs, lock time, with
 * every script as opcodes. `signed`: the witnesses are real; otherwise they are what signing will produce.
 */
export function TxAnatomy({ chain, version, lockTime, inputs, outputs, signed }: { chain: Chain; version: number; lockTime: number; inputs: AnatomyInput[]; outputs: AnatomyOutput[]; signed: boolean }) {
  const unit = useUnit()
  const inBytes = (i: AnatomyInput) => 40 + varint(i.scriptSig ?? 0) + (i.scriptSig ?? 0)
  const outBytes = (o: AnatomyOutput) => 8 + varint(o.script.length) + o.script.length
  const segwit = inputs.some((i) => i.witnessBytes > 0)
  const base = 4 + varint(inputs.length) + inputs.reduce((n, i) => n + inBytes(i), 0) + varint(outputs.length) + outputs.reduce((n, o) => n + outBytes(o), 0) + 4
  // an input with no witness still writes its empty item count once the tx is segwit
  const witness = segwit ? 2 + inputs.reduce((n, i) => n + (i.witnessBytes || 1), 0) : 0
  const weight = base * 4 + witness
  const amount = (sats: number) => (
    <span className="font-mono text-xs tabular-nums">
      {formatAmount(sats, unit)} <UnitLabel chain={chain} />
    </span>
  )
  const linked = (href: string | undefined, text: string) =>
    href ? (
      <Link href={href} className="font-mono text-xs underline-offset-2 hover:underline" onClick={(e) => e.stopPropagation()}>
        {text}
      </Link>
    ) : (
      <span className="font-mono text-xs">{text}</span>
    )
  return (
    <div className="flex flex-col gap-4">
      <div className="divide-y rounded-xl border bg-muted/20">
        <Field name="Version" size={4}>
          <Code>{hexLe(version, 4)}</Code> version {version}
        </Field>
        {segwit && (
          <Field name="Marker · flag" size={2} witness>
            <Code>00 01</Code> this transaction carries witness data
          </Field>
        )}
      </div>

      <Group title={`Inputs · ${inputs.length}`} sub="the coins it spends, and what unlocks each one">
        {inputs.map((i, n) => (
          <Reveal
            key={`${i.txid}:${i.vout}`}
            title={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono text-xs text-muted-foreground">#{n}</span>
                {i.coinbase ? <span className="text-xs">coinbase</span> : <span className="font-mono text-xs">{shorten(i.txid, 6)}:{i.vout}</span>}
                {i.amount !== undefined && amount(i.amount)}
                {i.witness && <PathBadge label={i.witness.label} pq={i.witness.pq} />}
                {i.tag && <Badge variant="outline">{i.tag}</Badge>}
              </span>
            }
            hint={`${fmt(inBytes(i))} B${i.witnessBytes ? ` + ${fmt(i.witnessBytes)} B witness` : ""}`}
          >
            <div className="divide-y rounded-lg border bg-background/40">
              <Field name="Previous output" size={36}>
                {linked(i.href, `${shorten(i.txid, 10)}:${i.vout}`)} {i.address && <>· at {shorten(i.address, 8)}</>}
              </Field>
              <Field name="scriptSig" size={inBytes(i) - 40}>
                {i.scriptSig ? `${i.scriptSig} bytes: a pre-segwit unlock` : "empty: the unlock is in the witness, where bytes cost a quarter"}
              </Field>
              <Field name="Sequence" size={4}>
                <Code>{hexLe(i.sequence, 4)}</Code> {sequenceNote(i.sequence)}
              </Field>
            </div>
            {i.spk && (
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium">Locking script of the coin: what must be satisfied</div>
                <ScriptView script={i.spk} where="output" />
              </div>
            )}
            {i.witness && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium">
                    Witness{" "}
                    {i.witness.valid !== undefined && (
                      <span className={i.witness.valid ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}>· signature {i.witness.valid ? "valid" : "invalid"}</span>
                    )}
                  </span>
                  <span className="font-mono text-muted-foreground">{signed ? "" : "as signing will make it · "}{fmt(i.witnessBytes)} B</span>
                </div>
                {(() => {
                  const parts: Part[] = [
                    ...i.witness.sigParts,
                    { label: "leaf script", size: i.witness.script.length, tone: "op", note: "the one leaf this spend reveals" },
                    { label: "control block", size: i.witness.control.length, tone: "hash", note: "leaf version, then the sibling hashes up to the root" },
                  ]
                  return (
                    <>
                      <SizeBar parts={parts} className="h-3.5" />
                      <Legend parts={parts} compact />
                    </>
                  )
                })()}
                <div className="text-xs font-medium">Revealed leaf script · leaf version 0x{i.witness.version.toString(16)}</div>
                <ScriptView script={i.witness.script} where="leaf" version={i.witness.version} />
                <div className="text-xs font-medium">Control block</div>
                <Bytes bytes={i.witness.control} parts={controlParts(i.witness.control, i.witness.version)} />
              </div>
            )}
          </Reveal>
        ))}
      </Group>

      <Group title={`Outputs · ${outputs.length}`} sub="the new coins it creates">
        {outputs.map((o, n) => (
          <Reveal
            key={n}
            title={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono text-xs text-muted-foreground">#{n}</span>
                {amount(o.amount)}
                <span className="text-xs text-muted-foreground">→</span>
                {o.address ? linked(o.href, shorten(o.address, 8)) : <span className="font-mono text-xs">{o.script[0] === 0x6a ? "OP_RETURN" : "script"}</span>}
                {o.tag && <Badge variant="outline">{o.tag}</Badge>}
              </span>
            }
            hint={`${fmt(outBytes(o))} B`}
          >
            <div className="divide-y rounded-lg border bg-background/40">
              <Field name="Amount" size={8}>
                <Code>{hexLe(o.amount, 8)}</Code> {fmt(o.amount)} sat, little-endian
              </Field>
              <Field name="Script length" size={varint(o.script.length)}>
                <Code>{o.script.length.toString(16).padStart(2, "0")}</Code> {o.script.length} bytes follow
              </Field>
            </div>
            <div className="text-xs font-medium">Locking script: what a future spend must satisfy</div>
            <ScriptView script={o.script} where="output" />
          </Reveal>
        ))}
      </Group>

      <div className="divide-y rounded-xl border bg-muted/20">
        <Field name="Lock time" size={4}>
          <Code>{hexLe(lockTime, 4)}</Code> {lockTime === 0 ? "none" : lockTime < 500_000_000 ? `only valid after block ${fmt(lockTime)}: it can't be slipped into an older block` : "a timestamp"}
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border bg-card px-3 py-2.5 font-mono text-xs">
        <span>{fmt(base)} B × 4</span>
        {witness > 0 && (
          <>
            <span className="text-muted-foreground">+</span>
            <span>{fmt(witness)} B witness</span>
          </>
        )}
        <span className="text-muted-foreground">=</span>
        <span>{fmt(weight)} WU</span>
        <span className="text-muted-foreground">→</span>
        <span className="font-semibold">{fmt(Math.ceil(weight / 4))} vB</span>
        <span className="ml-auto font-sans text-muted-foreground">{fmt(base + witness)} bytes on the wire</span>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// A signed transaction, re-checked in the browser before it is broadcast

type SignedRow = { label: string; pq: boolean; bytes: number; ok: boolean }

/** Every P2MR input of `hex`: its leaf must hash up to the coin the PSBT says it spends, and its signature verify. */
export function SignedCheck({ hex, psbt }: { hex: string; psbt: Uint8Array }) {
  const [rows, setRows] = useState<SignedRow[] | null>(null)
  useEffect(() => {
    // after the dialog paints: a SHRINCS verification takes a moment
    const t = setTimeout(() => {
      try {
        const tx = parseTxHex(hex)
        const expected = Transaction.fromPSBT(psbt, { allowUnknownOutputs: true, allowUnknownInputs: true })
        const spent = Array.from({ length: expected.inputsLength }, (_, i) => expected.getInput(i).witnessUtxo!)
        if (spent.some((x) => !x)) return setRows([]) // the sighash covers every spent output: without one, nothing to say
        const unsigned = sighashTx(tx)
        const out: SignedRow[] = []
        for (let i = 0; i < tx.inputsLength; i++) {
          const w = readP2mrWitness(tx.getInput(i).finalScriptWitness)
          if (!w || !spent[i]) continue
          let ok = false
          try {
            ok = w.kind !== "unknown" && eq(w.scriptPubKey, spent[i].script) && Object.values(verifyP2mrWitness(w, unsigned, i, spent)).every((v) => v !== false)
          } catch {}
          out.push({
            label: `#${i} · ${w.counter === undefined ? "Everyday leaf" : `${w.kind === "hybrid" ? "Hybrid" : "SHRINCS"} ${w.counter === null ? "stateless" : `key #${w.counter}`}`}`,
            pq: w.counter !== undefined,
            bytes: w.sig.length,
            ok,
          })
        }
        setRows(out)
      } catch {
        setRows([])
      }
    }, 50)
    return () => clearTimeout(t)
  }, [hex, psbt])
  if (!rows?.length) return rows ? null : <p className="text-center text-xs text-muted-foreground">Checking the signatures in this browser…</p>
  const good = rows.every((r) => r.ok)
  return (
    <div className={cn("flex flex-col gap-2 rounded-lg border p-3", good ? "border-emerald-500/30 bg-emerald-500/5" : "border-destructive/40 bg-destructive/5")}>
      <div className="flex items-center gap-2 text-sm font-medium">
        {good ? <ShieldCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" /> : <XIcon className="size-4 text-destructive" />}
        {good ? `Checked here: ${rows.length === 1 ? "the signature is" : `all ${rows.length} signatures are`} valid` : "A signature didn't verify here: don't broadcast"}
      </div>
      <ul className="flex flex-col gap-1">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center justify-between gap-2 font-mono text-xs">
            <span className={r.pq ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}>{r.label}</span>
            <span className="text-muted-foreground">
              {fmt(r.bytes)} B {r.ok ? "✓" : "✗"}
            </span>
          </li>
        ))}
      </ul>
      <Explain label="What was checked?">
        Each input&apos;s revealed leaf was hashed up to the Merkle root of the coin it spends, and its signature verified against the key in that leaf, over this exact transaction. It&apos;s the same check a node will
        run.
      </Explain>
    </div>
  )
}
