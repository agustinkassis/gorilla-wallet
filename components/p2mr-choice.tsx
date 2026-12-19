"use client"

// Choosing a SHRINCSNET wallet type (HashCover or Waystone): the two option cards of the "isn't on SHRINCSNET yet"
// gate, and the "More info" dialog that draws both side by side.
import { Fragment, useState } from "react"
import { ArrowRightIcon, CheckIcon, InfoIcon, ShieldAlertIcon, ShieldCheckIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { SizeBar, fmt, type Part } from "@/components/p2mr-ui"
import { P2MR_SCHEMES, SHRINCS_STATEFUL, p2mrWitnessParts, p2mrWitnessSize, type P2mrMode, type P2mrScheme } from "@/lib/p2mr"
import { cn } from "@/lib/utils"

const SCHEMES = Object.keys(P2MR_SCHEMES) as P2mrScheme[]

type LeafArt = { version: string; name: string; alg: string; asm: string }
const CHOICE: Record<P2mrScheme, { pitch: string; ecc: LeafArt; pqc: LeafArt; points: (w: Record<P2mrMode, number>) => string[]; flow: string[]; pick: string }> = {
  tapscript: {
    pitch: "Taproot as it is today, plus one new opcode. Both leaves are ordinary tapscript; SHRINCS is checked by OP_CHECKSHRINCS.",
    ecc: { version: "0xc0", name: "secp256k1 leaf", alg: "Schnorr · BIP 340", asm: "<secp256k1 key> OP_CHECKSIG" },
    pqc: { version: "0xc0", name: "SHRINCS leaf", alg: "OP_CHECKSHRINCS", asm: "<SHRINCS key> OP_CHECKSHRINCS" },
    points: (w) => [
      `Everyday spend: secp256k1, the key type Taproot uses today, ${fmt(w.ecc)} B of witness`,
      `Post-quantum spend: SHRINCS on its own, from ${fmt(w.stateful)} B`,
      "The smallest of the two, in both paths",
    ],
    flow: ["message m", "SHRINCS signs m", "witness: SHRINCS signature"],
    pick: "Pick it for the smallest transactions and the least that is new: one opcode on top of today's tapscript.",
  },
  waystone: {
    pitch: "The Delving proposal, revised: a leaf version per algorithm family, a bigger curve, and a post-quantum leaf that needs two signatures at once.",
    ecc: { version: "0xc4", name: "P-521 leaf", alg: "Schnorr · P-521", asm: "<P-521 key> OP_CHECKSIG" },
    pqc: { version: "0xc2", name: "Hybrid leaf", alg: "OP_CHECKSIG · key type 0x03", asm: "<0x03 ‖ SHRINCS key ‖ P-521 key> OP_CHECKSIG" },
    points: (w) => [
      `Classical spend: P-521, a much larger curve, ${fmt(w.ecc)} B of witness`,
      `Post-quantum spend: P-521 and SHRINCS together, from ${fmt(w.stateful)} B`,
      "The hybrid holds if either one of the two is ever broken",
    ],
    flow: ["message m", "P-521 signs m → e", "SHRINCS signs m ‖ e", "witness: e ‖ SHRINCS signature"],
    pick: "Pick it for defence in depth: a post-quantum spend that survives a flaw in SHRINCS or a break of P-521, at a higher cost per input.",
  },
}

/** One spend path's witness at the wallet's first signature: the three items by part, and its size with length prefixes */
function witnessOf(scheme: P2mrScheme, mode: P2mrMode) {
  const { shrincs, sig, script, control } = p2mrWitnessParts(scheme, mode, 0)
  // what the signature holds besides SHRINCS: an ECC signature (64 or 132 B) and, in Waystone's 0xc2, a hash type byte
  const extra = sig - shrincs
  const ecc = extra >= 64 ? extra - (shrincs ? 1 : 0) : 0
  const parts: Part[] = [
    ...(ecc ? [{ label: `${P2MR_SCHEMES[scheme].ecc} signature`, size: ecc, tone: "ecc" as const }] : []),
    ...(shrincs ? [{ label: "SHRINCS signature", size: shrincs, tone: mode === "stateless" ? ("sl" as const) : ("sf" as const) }] : []),
    ...(extra - ecc ? [{ label: "hash type", size: extra - ecc, tone: "type" as const }] : []),
    { label: "leaf script", size: script, tone: "op" },
    { label: "control block", size: control, tone: "hash" },
  ]
  return { parts, size: p2mrWitnessSize(scheme, mode, 0) }
}
const sizes = (scheme: P2mrScheme) => ({ stateful: witnessOf(scheme, "stateful").size, stateless: witnessOf(scheme, "stateless").size, ecc: witnessOf(scheme, "ecc").size })
/** witness bytes weigh a quarter of the rest */
const vb = (bytes: number) => `${fmt(Math.ceil(bytes / 4))} vB`

// ---------------------------------------------------------------------------------------------------------------
// The address as a drawing: a root and its two leaves

function Leaf({ leaf, pq, big }: { leaf: LeafArt; pq: boolean; big?: boolean }) {
  const Icon = pq ? ShieldCheckIcon : ShieldAlertIcon
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5 rounded-lg border p-2", pq ? "border-emerald-500/50 bg-emerald-500/5" : "border-amber-500/50 bg-amber-500/5")}>
      <div className="flex items-center gap-1.5">
        <Icon className={cn("size-3.5 shrink-0", pq ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400")} />
        <span className="text-xs font-medium">{leaf.name}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
        <span className="rounded bg-muted px-1 font-mono text-[10px]">{leaf.version}</span>
        {leaf.alg}
      </div>
      {big && <code className="mt-1 rounded bg-background/60 px-1.5 py-1 font-mono text-[10px] leading-relaxed break-words">{leaf.asm}</code>}
      {big && <div className={cn("text-[11px]", pq ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300")}>{pq ? "post-quantum" : "not post-quantum"}</div>}
    </div>
  )
}

function TreeArt({ scheme, big }: { scheme: P2mrScheme; big?: boolean }) {
  const c = CHOICE[scheme]
  return (
    <div className="flex flex-col items-center" role="img" aria-label={`${P2MR_SCHEMES[scheme].name}: an address is a Merkle root over a ${c.ecc.name} and a ${c.pqc.name}`}>
      <div className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1 text-center">
        <div className="font-mono text-[11px]">tb1z… = OP_2 &lt;root&gt;</div>
        {big && <div className="text-[10px] text-muted-foreground">the address: 32 bytes, a hash of both leaves</div>}
      </div>
      <svg viewBox="0 0 100 20" preserveAspectRatio="none" className="h-4 w-full text-border" aria-hidden>
        <path d="M50 0 V10 M25 20 V10 H75 V20" fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="grid w-full grid-cols-2 gap-2">
        <Leaf leaf={c.ecc} pq={false} big={big} />
        <Leaf leaf={c.pqc} pq big={big} />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// The two options

export function SchemePicker({ value, onChange }: { value?: P2mrScheme; onChange: (s: P2mrScheme) => void }) {
  const [info, setInfo] = useState<P2mrScheme | null>(null)
  return (
    <>
      <div role="radiogroup" aria-label="Wallet type" className="grid gap-3 text-left sm:grid-cols-2">
        {SCHEMES.map((scheme) => {
          const on = value === scheme
          return (
            <div key={scheme} className={cn("flex flex-col rounded-xl border transition-colors", on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-foreground/30")}>
              <button type="button" role="radio" aria-checked={on} onClick={() => onChange(scheme)} className="flex flex-1 flex-col gap-3 rounded-t-xl p-3 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                <span className="flex items-start gap-2">
                  <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40")}>
                    {on && <CheckIcon className="size-3" />}
                  </span>
                  <span className="text-sm leading-tight font-semibold">{P2MR_SCHEMES[scheme].label}</span>
                </span>
                <TreeArt scheme={scheme} />
                <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {CHOICE[scheme].points(sizes(scheme)).map((p) => (
                    <li key={p} className="flex gap-1.5">
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
                      {p}
                    </li>
                  ))}
                </ul>
              </button>
              <div className="border-t px-1.5 py-1">
                <Button type="button" variant="ghost" size="sm" className="gap-1.5 text-xs" onClick={() => setInfo(scheme)}>
                  <InfoIcon /> More info
                </Button>
              </div>
            </div>
          )
        })}
      </div>
      <SchemeInfo
        focus={info}
        onClose={() => setInfo(null)}
        onPick={(s) => {
          onChange(s)
          setInfo(null)
        }}
      />
    </>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// More info: both types drawn side by side, and compared

const Section = ({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-2">
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
    {children}
  </section>
)

const THREATS = ["Today", "A quantum computer breaks elliptic curves", "A flaw is found in SHRINCS"]
/** does a leaf's signature still hold, per THREATS */
const SURVIVES: Record<P2mrScheme, [string, boolean[]][]> = {
  tapscript: [
    ["secp256k1 leaf", [true, false, true]],
    ["SHRINCS leaf", [true, true, false]],
  ],
  waystone: [
    ["P-521 leaf", [true, false, true]],
    ["Hybrid leaf", [true, true, true]],
  ],
}

function SchemeInfo({ focus, onClose, onPick }: { focus: P2mrScheme | null; onClose: () => void; onPick: (s: P2mrScheme) => void }) {
  const w = { tapscript: sizes("tapscript"), waystone: sizes("waystone") }
  const everyday = SCHEMES.flatMap((s) => (["ecc", "stateful"] as const).map((mode) => ({ s, mode, ...witnessOf(s, mode) })))
  const widest = Math.max(...everyday.map((e) => e.size))
  const rows: [string, string, string][] = [
    ["Leaf versions", "0xc0 for both: ordinary tapscript", "0xc4 for the classical key, 0xc2 for the post-quantum one"],
    ["Classical key", "secp256k1, 64 B Schnorr signature", "P-521, 132 B Schnorr signature"],
    ["Post-quantum check", "OP_CHECKSHRINCS (0xd2): SHRINCS alone", "OP_CHECKSIG, key type 0x03: P-521, then SHRINCS over m ‖ that signature"],
    ["Classical spend", `${fmt(w.tapscript.ecc)} B witness · ${vb(w.tapscript.ecc)}`, `${fmt(w.waystone.ecc)} B witness · ${vb(w.waystone.ecc)}`],
    ["Post-quantum spend, first key", `${fmt(w.tapscript.stateful)} B witness · ${vb(w.tapscript.stateful)}`, `${fmt(w.waystone.stateful)} B witness · ${vb(w.waystone.stateful)}`],
    ["Post-quantum spend, stateless", `${fmt(w.tapscript.stateless)} B witness · ${vb(w.tapscript.stateless)}`, `${fmt(w.waystone.stateless)} B witness · ${vb(w.waystone.stateless)}`],
    ["A post-quantum spend holds while", "SHRINCS holds", "P-521 or SHRINCS holds: forging takes breaking both"],
    ["Tripwire", "none", "none in Waystone. SHRINCSNET still has one: if it's spent, the P-521 leaf (0xc4) is refused. The hybrid leaf never is."],
    ["On SHRINCSNET", "its own rules: OP_CHECKSHRINCS is enforced", "runs on the network's earlier Delving rules; Waystone hasn't fixed the hybrid's bytes yet"],
  ]
  return (
    <Dialog open={focus !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] grid-cols-1 gap-6 overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8">HashCover and Waystone, side by side</DialogTitle>
          <DialogDescription>
            Both make P2MR addresses: a Merkle tree of two leaves, one classical and one post-quantum. Spending shows one leaf and signs with it. They differ in what the leaves hold.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          {SCHEMES.map((s) => (
            <div key={s} className={cn("flex flex-col gap-3 rounded-xl border p-3", focus === s && "border-primary ring-1 ring-primary")}>
              <div>
                <div className="text-sm font-semibold">{P2MR_SCHEMES[s].label}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{CHOICE[s].pitch}</p>
              </div>
              <TreeArt scheme={s} big />
              <div className="flex flex-col gap-1.5">
                <div className="text-xs font-medium">A post-quantum signature</div>
                <div className="flex flex-wrap items-center gap-1">
                  {CHOICE[s].flow.map((step, i) => (
                    <Fragment key={step}>
                      {i > 0 && <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" />}
                      <span className={cn("rounded-md border px-1.5 py-0.5 font-mono text-[10px]", /P-521/.test(step) && i < CHOICE[s].flow.length - 1 ? "border-amber-500/50 bg-amber-500/10" : /SHRINCS signs/.test(step) ? "border-fuchsia-500/50 bg-fuchsia-500/10" : "bg-muted/50")}>
                        {step}
                      </span>
                    </Fragment>
                  ))}
                </div>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">{CHOICE[s].pick}</p>
              <Button type="button" size="sm" variant={focus === s ? "default" : "outline"} className="mt-auto" onClick={() => onPick(s)}>
                Choose {P2MR_SCHEMES[s].name}
              </Button>
            </div>
          ))}
        </div>

        <Section title="What a spend costs" hint="Witness bytes of one input, to scale. They weigh a quarter of other bytes, so 4 B cost 1 vB.">
          <div className="flex flex-col gap-2">
            {everyday.map((e) => (
              <div key={e.s + e.mode} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 text-xs sm:grid-cols-[11rem_1fr_auto]">
                <span className="truncate">
                  {P2MR_SCHEMES[e.s].name} · <span className="text-muted-foreground">{CHOICE[e.s][e.mode === "ecc" ? "ecc" : "pqc"].name}</span>
                </span>
                <SizeBar parts={e.parts} total={widest} className="order-last col-span-2 h-3.5 sm:order-none sm:col-span-1" />
                <span className="font-mono text-[11px] text-muted-foreground">
                  {fmt(e.size)} B · {vb(e.size)}
                </span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {(
              [
                ["bg-amber-500", "classical signature"],
                ["bg-fuchsia-500", "SHRINCS signature"],
                ["bg-zinc-400 dark:bg-zinc-500", "leaf script"],
                ["bg-indigo-500", "control block"],
              ] as const
            ).map(([dot, label]) => (
              <span key={label} className="flex items-center gap-1">
                <span className={cn("size-2 rounded-full", dot)} /> {label}
              </span>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            The post-quantum bars are the wallet&apos;s first signature. Each of the {SHRINCS_STATEFUL} one-time keys adds 16 B to the one before; after them signatures are stateless, about {fmt(w.tapscript.stateless)} B in
            HashCover and {fmt(w.waystone.stateless)} B in Waystone.
          </p>
        </Section>

        <Section title="What still holds if something breaks" hint="Whether a signature through each leaf can still be trusted.">
          <div className="overflow-x-auto">
            <div className="grid min-w-[30rem] grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))] items-center gap-x-2 gap-y-1.5 text-xs">
              <span />
              {THREATS.map((t) => (
                <span key={t} className="text-center text-[11px] leading-tight text-muted-foreground">
                  {t}
                </span>
              ))}
              {SCHEMES.flatMap((s) =>
                SURVIVES[s].map(([leaf, holds]) => (
                  <Fragment key={s + leaf}>
                    <span>
                      {P2MR_SCHEMES[s].name} · <span className="text-muted-foreground">{leaf}</span>
                    </span>
                    {holds.map((ok, i) => (
                      <span
                        key={i}
                        className={cn("flex items-center justify-center gap-1 rounded-md py-1", ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-destructive/10 text-destructive")}
                      >
                        {ok ? <CheckIcon className="size-3.5" /> : <XIcon className="size-3.5" />}
                        {ok ? "holds" : "forgeable"}
                      </span>
                    ))}
                  </Fragment>
                )),
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            A coin can be spent through either of its leaves, so a forgeable leaf is a risk once its key is public. Keys stay hidden inside the address until it spends, which is one more reason to receive on a fresh
            address every time.
          </p>
        </Section>

        <Section title="Compared">
          <div className="overflow-x-auto">
            <div className="grid min-w-[30rem] grid-cols-[minmax(0,0.8fr)_repeat(2,minmax(0,1fr))] gap-x-3 text-xs">
              <span className="border-b pb-1.5" />
              {SCHEMES.map((s) => (
                <span key={s} className={cn("border-b pb-1.5 font-semibold", focus === s && "text-primary")}>
                  {P2MR_SCHEMES[s].name}
                </span>
              ))}
              {rows.map(([what, a, b]) => (
                <Fragment key={what}>
                  <span className="border-b py-1.5 text-muted-foreground">{what}</span>
                  <span className="border-b py-1.5">{a}</span>
                  <span className="border-b py-1.5">{b}</span>
                </Fragment>
              ))}
            </div>
          </div>
        </Section>

        <Section title="The same in both">
          <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
            <li>One SHRINCS key per wallet, in every address: {SHRINCS_STATEFUL} small one-time signatures, then stateless ones without limit.</li>
            <li>The SHRINCS secret (and Waystone&apos;s P-521 one) comes straight from the recovery words, not from the account key.</li>
            <li>The choice is fixed for the wallet: its addresses depend on it. A restore needs the words, the passphrase and this choice.</li>
          </ul>
        </Section>
      </DialogContent>
    </Dialog>
  )
}
