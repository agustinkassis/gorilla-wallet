"use client"

// "Choose protection": the kind of Hashstone wallet a SHRINCSNET account is, asked once by the gate. Three cards, and
// a dialog that walks through them: what each survives, what it costs, and all three side by side.
import { useId, useState } from "react"
import { ArrowLeftIcon, ArrowRightIcon, AtomIcon, CheckIcon, CoinsIcon, HashIcon, KeyRoundIcon, ShieldAlertIcon, ShieldCheckIcon, SunIcon, type LucideIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { fmt } from "@/components/p2mr-ui"
import { P2MR_SCHEMES, SHRINCS_STATEFUL, p2mrWitnessSize, type P2mrMode, type P2mrScheme } from "@/lib/p2mr"
import { cn } from "@/lib/utils"

type Kind = Exclude<P2mrScheme, "waystone">
type Algo = "secp256k1" | "P-521" | "SHRINCS"
/** a layer signs every spend, waits as the fallback, or is broken in the scenario shown */
type LayerState = "on" | "standby" | "broken"

const ALGOS: Record<Algo, { paint: string; dot: string; badge: string }> = {
  secp256k1: { paint: "#fbbf24", dot: "bg-amber-500", badge: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200" },
  "P-521": { paint: "#38bdf8", dot: "bg-sky-500", badge: "border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-200" },
  SHRINCS: { paint: "#e879f9", dot: "bg-fuchsia-500", badge: "border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-800 dark:text-fuchsia-200" },
}

/** vbytes of a one-input payment with change: 137 B outside the witness, ×4, plus the witness and its two marker bytes */
const paymentSize = (scheme: P2mrScheme, mode: P2mrMode, used = 0) => (137 * 4 + 2 + p2mrWitnessSize(scheme, mode, used)) / 4
const lowest = paymentSize("tapscript", "ecc")
const times = (mode: P2mrMode, used?: number) => Math.round(paymentSize("always", mode, used) / lowest)
const vb = (n: number) => `${fmt(Math.ceil(n))} vB`
const LAST_SMALL = SHRINCS_STATEFUL - 1

type KindInfo = { everyday: Algo[]; fallback: boolean; level: number; protection: string; fee: string; tagline: string; about: string; bestFor: string; cost: string }
const KINDS: Record<Kind, KindInfo> = {
  tapscript: {
    everyday: ["secp256k1"],
    fallback: true,
    level: 1,
    protection: "Single",
    fee: "Smallest fee",
    tagline: "Bitcoin's own signature every day, with SHRINCS in reserve.",
    about: "Everyday spends carry one secp256k1 signature, the kind Bitcoin uses today. If it's ever cracked, you spend with SHRINCS instead.",
    bestFor: "Frequent payments and small amounts",
    cost: "The smallest transactions of the three.",
  },
  double: {
    everyday: ["secp256k1", "P-521"],
    fallback: true,
    level: 2,
    protection: "Double",
    fee: `+${Math.round((paymentSize("double", "ecc") / lowest - 1) * 10) * 10}% fee`,
    tagline: "Two different curves sign every spend, with SHRINCS in reserve.",
    about: "Everyday spends carry two signatures on two different curves, so cracking one isn't enough. If both ever fall, the fallback adds SHRINCS.",
    bestFor: "Savings you still spend from",
    cost: "A little more than Lowest fee on every spend.",
  },
  always: {
    everyday: ["secp256k1", "P-521", "SHRINCS"],
    fallback: false,
    level: 3,
    protection: "Triple",
    fee: `${times("stateful")}–${times("stateless")}× fee`,
    tagline: "All three sign every spend. Quantum-safe from day one.",
    about: "Every spend carries all three signatures, and there's no cheaper way in. Your coins stay protected even if your public keys are leaked.",
    bestFor: "Coins you rarely move",
    cost: `About ${times("stateful")}× Lowest fee at first, up to ${times("stateful", LAST_SMALL)}× as its ${SHRINCS_STATEFUL} small signatures are used, then ${times("stateless")}×.`,
  },
}
const ORDER: Kind[] = ["tapscript", "double", "always"]
export const DEFAULT_KIND: P2mrScheme = "double"

const layersOf = (kind: Kind): Algo[] => (KINDS[kind].fallback ? [...KINDS[kind].everyday, "SHRINCS"] : KINDS[kind].everyday)

// ---------------------------------------------------------------------------------------------------------------
// What if: which layers each scenario breaks, and what that leaves

type Scenario = "today" | "secp" | "quantum" | "shrincs"
const SCENARIOS: Record<Scenario, { label: string; icon: LucideIcon; breaks: Algo[] }> = {
  today: { label: "Today", icon: SunIcon, breaks: [] },
  secp: { label: "secp256k1 is cracked", icon: KeyRoundIcon, breaks: ["secp256k1"] },
  quantum: { label: "Quantum computer", icon: AtomIcon, breaks: ["secp256k1", "P-521"] },
  shrincs: { label: "Flaw in SHRINCS", icon: HashIcon, breaks: ["SHRINCS"] },
}
// A coin can be spent through any of its leaves, so a leaf whose algorithms are all broken is a risk once its keys show
const OUTCOME: Record<Kind, Record<Scenario, { safe: boolean; title: string; text: string }>> = {
  tapscript: {
    today: { safe: true, title: "Protected", text: "secp256k1 signs. SHRINCS waits, hidden inside the address." },
    secp: { safe: false, title: "Safe only while your keys are hidden", text: "Coins on addresses that never spent can move with SHRINCS. An address whose public key is known is at risk." },
    quantum: { safe: false, title: "Safe only while your keys are hidden", text: "Coins on addresses that never spent can move with SHRINCS. An address whose public key is known is at risk." },
    shrincs: { safe: false, title: "Safe if you never used the fallback", text: "Everyday spends still hold. But the fallback is SHRINCS alone, and one SHRINCS key serves the whole wallet: once used, it's public." },
  },
  double: {
    today: { safe: true, title: "Protected twice", text: "secp256k1 and P-521 both sign. SHRINCS waits, hidden inside the address." },
    secp: { safe: true, title: "Still protected", text: "P-521 still has to sign, so a cracked secp256k1 isn't enough to take a coin." },
    quantum: { safe: false, title: "Safe only while your keys are hidden", text: "Both curves fall. Coins on addresses that never spent can move with the SHRINCS fallback. An address whose public keys are known is at risk." },
    shrincs: { safe: true, title: "Still protected", text: "The fallback asks for all three signatures, so the two curves still guard it." },
  },
  always: {
    today: { safe: true, title: "Protected three times", text: "All three algorithms sign every spend." },
    secp: { safe: true, title: "Still protected", text: "P-521 and SHRINCS still have to sign." },
    quantum: { safe: true, title: "Still protected", text: "Both curves fall, but SHRINCS still has to sign, even if your public keys are known." },
    shrincs: { safe: true, title: "Still protected", text: "secp256k1 and P-521 still have to sign." },
  },
}

// ---------------------------------------------------------------------------------------------------------------
// The illustrations: one scene per kind. Each part takes its algorithm's color, dashed while it waits as the fallback

type StateOf = (a: Algo) => LayerState
const BROKEN = "#ef4444"
const EASE = "transition-all duration-700 ease-out-expo"
const paint = (algo: Algo, state: LayerState) => {
  const color = state === "broken" ? BROKEN : ALGOS[algo].paint
  return { fill: color, stroke: color, fillOpacity: state === "standby" ? 0.3 : 1, strokeWidth: 1.75, strokeDasharray: state === "standby" ? "4 4" : undefined, strokeLinejoin: "round" as const, className: EASE }
}

const Coin = ({ x, y, r }: { x: number; y: number; r: number }) => (
  <g transform={`translate(${x} ${y})`}>
    <circle r={r} fill="#f7931a" />
    <circle r={r * 0.8} fill="none" stroke="#fff" strokeOpacity="0.5" />
    <text textAnchor="middle" dominantBaseline="central" fontSize={r} fontWeight="700" fill="#fff" aria-hidden>
      ₿
    </text>
  </g>
)

/** Lowest fee: the coin flies light on a paper plane, with a parachute in reserve */
function PlaneScene({ state }: { state: StateOf }) {
  const plane = state("secp256k1")
  const chute = state("SHRINCS")
  const cloud = "M0 0 a11 11 0 0 1 3 -21 a17 17 0 0 1 32 -4 a13 13 0 0 1 18 25Z"
  return (
    <>
      <g fill="#fff">
        <path d={cloud} transform="translate(14 72)" fillOpacity="0.55" />
        <path d={cloud} transform="translate(206 200) scale(1.3)" fillOpacity="0.7" />
        <path d={cloud} transform="translate(-14 206) scale(1.5)" fillOpacity="0.8" />
      </g>
      <g {...paint("SHRINCS", chute)}>
        <path d="M86 46 C88 4 188 4 190 46 Q177 36 164 46 Q151 36 138 46 Q125 36 112 46 Q99 36 86 46Z" />
        <path d="M86 46 L132 72 M112 46 L135 70 M164 46 L141 70 M190 46 L144 72" fill="none" />
      </g>
      {chute === "broken" && <path d="M146 15 l-7 9 l9 4 l-6 12" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" />}
      <Coin x={138} y={80} r={17} />
      <g className={EASE} style={{ transformOrigin: "150px 120px", transform: plane === "broken" ? "translate(-6px, 26px) rotate(28deg)" : undefined }}>
        {plane !== "broken" && <path d="M16 118 H60 M34 134 H88 M12 150 H72" stroke="#fff" strokeOpacity="0.8" strokeWidth="3" strokeLinecap="round" />}
        <g {...paint("secp256k1", plane)}>
          <path d="M225 62 L70 104 L120 126Z" />
          <path d="M225 62 L140 134 L186 160Z" />
          <path d="M225 62 L120 126 L128 168Z" />
          <path d="M225 62 L128 168 L148 139Z" />
        </g>
        <path d="M225 62 L70 104 L120 126Z" fill="#fff" fillOpacity="0.45" />
        <path d="M225 62 L140 134 L186 160Z" fill="#fff" fillOpacity="0.25" />
        <path d="M225 62 L120 126 L128 168Z" fill="#000" fillOpacity="0.22" />
        {plane === "broken" && <path d="M150 82 l8 12 l-12 6 l10 14" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" />}
      </g>
    </>
  )
}

const KEY = "M12 -4 H50 V4 H47 V11 H41 V4 H37 V9 H31 V4 H12 A12.65 12.65 0 1 1 12 -4Z M5 0 A5 5 0 1 0 -5 0 A5 5 0 1 0 5 0Z"
const KeyShape = ({ algo, state }: { algo: Algo; state: LayerState }) => (
  <g className={EASE} style={{ transform: state === "broken" ? "translateX(-10px)" : undefined }}>
    <path d={KEY} fillRule="evenodd" {...paint(algo, state)} />
    {state === "broken" && <path d="M21 -8 l5 6 l-5 4 l5 7" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinejoin="round" />}
  </g>
)

/** Double protection: a safe that takes two different keys, with a spare one in the case below */
function SafeScene({ state }: { state: StateOf }) {
  return (
    <>
      <rect x="-400" y="196" width="1080" height="40" fill="#000" fillOpacity="0.25" />
      <g transform="translate(30 88)">
        <KeyShape algo="secp256k1" state={state("secp256k1")} />
      </g>
      <g transform="translate(250 88) scale(-1 1)">
        <KeyShape algo="P-521" state={state("P-521")} />
      </g>
      <rect x="78" y="22" width="124" height="132" rx="13" fill="#64748b" />
      <rect x="78" y="22" width="124" height="126" rx="13" fill="#94a3b8" />
      <rect x="90" y="34" width="100" height="102" rx="8" fill="#cbd5e1" stroke="#64748b" strokeWidth="2" />
      <g fill="#64748b">
        {[42, 128].flatMap((y) => [98, 182].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="2.5" />))}
        <rect x="73" y="78" width="9" height="20" rx="3" />
        <rect x="198" y="78" width="9" height="20" rx="3" />
      </g>
      <g stroke="#475569" strokeWidth="6" strokeLinecap="round">
        {[0, 60, 120].map((a) => (
          <path key={a} d="M140 51 V119" transform={`rotate(${a} 140 85)`} />
        ))}
        <circle cx="140" cy="85" r="26" fill="none" />
      </g>
      <Coin x={140} y={85} r={17} />
      <rect x="94" y="154" width="92" height="42" rx="4" fill="#fff" fillOpacity="0.12" stroke="#fff" strokeOpacity="0.55" strokeWidth="1.5" />
      <g transform="translate(121 174)">
        <KeyShape algo="SHRINCS" state={state("SHRINCS")} />
      </g>
    </>
  )
}

const TOWERS: { algo: Algo; x: number; top: number; w: number }[] = [
  { algo: "secp256k1", x: 76, top: 94, w: 38 },
  { algo: "P-521", x: 204, top: 94, w: 38 },
  { algo: "SHRINCS", x: 140, top: 66, w: 52 },
]

/** Always SHRINCS: a castle whose three towers all stand guard */
function CastleScene({ state }: { state: StateOf }) {
  return (
    <>
      <g fill="#fff">
        {[[20, 24, 1.4], [92, 20, 1], [104, 52, 1.5], [186, 26, 1.5], [222, 48, 1], [262, 74, 1.4], [16, 92, 1], [-40, 50, 1.4], [320, 40, 1.2]].map(([x, y, r]) => (
          <circle key={x} cx={x} cy={y} r={r} />
        ))}
      </g>
      <path d="M52 26 a17 17 0 1 0 14 26 a14 14 0 0 1 -14 -26Z" fill="#fde68a" />
      <path d="M-400 190 Q-130 150 140 182 T680 184 V400 H-400Z" fill="#1e1245" />
      <path d="M76 126 h10 v-9 h10 v9 h10 v-9 h10 v9 h48 v-9 h10 v9 h10 v-9 h10 v9 h10 V186 H76Z" fill="#8f7fc4" />
      {TOWERS.map(({ algo, x, top, w }) => {
        const s = state(algo)
        return (
          <g key={algo} transform={`translate(${x} ${top})`}>
            <rect x={-w / 2} width={w} height={186 - top} fill="#b9acdf" />
            <rect x={w / 2 - 9} width="9" height={186 - top} fill="#000" fillOpacity="0.12" />
            <path d="M-5 30 v-9 a5 5 0 0 1 10 0 v9Z" fill={s === "broken" ? "#3b2a6b" : "#fde68a"} className={EASE} />
            <g className={EASE} style={{ transform: s === "broken" ? "translate(5px, 3px) rotate(14deg)" : undefined }}>
              <path d="M0 -34 V-54" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
              <path d="M1 -54 L20 -48 L1 -42Z" {...paint(algo, s)} />
              <path d={`M0 -36 L${w / 2 + 6} 2 H${-w / 2 - 6}Z`} {...paint(algo, s)} />
            </g>
            {s === "broken" && <path d={`M${-w / 2 + 6} 6 l7 14 l-8 10 l10 14 l-6 12`} fill="none" stroke={BROKEN} strokeWidth="2.5" strokeLinejoin="round" />}
          </g>
        )
      })}
      <path d="M120 186 V158 a20 20 0 0 1 40 0 V186Z" fill="#1e1245" />
      <Coin x={140} y={163} r={15} />
    </>
  )
}

// vertical gradients: the background runs past the viewBox, so a wider box shows more scenery instead of bars
const SCENES: Record<Kind, { Scene: typeof PlaneScene; sky: [string, string]; label: string }> = {
  tapscript: { Scene: PlaneScene, sky: ["#1d7fc4", "#9bd8f5"], label: "A coin on a paper plane, with a parachute" },
  double: { Scene: SafeScene, sky: ["#0f5f59", "#17897d"], label: "A safe with a key on each side and a third in a glass case" },
  always: { Scene: CastleScene, sky: ["#1c1046", "#7a3fa8"], label: "A castle with three towers around a coin" },
}

function KindArt({ kind, scenario = "today", className }: { kind: Kind; scenario?: Scenario; className?: string }) {
  const id = useId()
  const { Scene, sky, label } = SCENES[kind]
  const { breaks } = SCENARIOS[scenario]
  const { everyday } = KINDS[kind]
  // the fallback steps in once every everyday signature is broken
  const fallbackIn = everyday.every((a) => breaks.includes(a))
  const stateOf: StateOf = (a) => (breaks.includes(a) ? "broken" : everyday.includes(a) || fallbackIn ? "on" : "standby")
  return (
    <svg
      viewBox="0 0 280 212"
      className={cn("block w-full", className)}
      role="img"
      aria-label={`${label}: ${layersOf(kind).map((a) => `${a} ${{ on: "signing", standby: "in reserve", broken: "broken" }[stateOf(a)]}`).join(", ")}`}
    >
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor={sky[0]} />
        <stop offset="1" stopColor={sky[1]} />
      </linearGradient>
      <rect x="-400" y="-2" width="1080" height="216" fill={`url(#${id})`} />
      <Scene state={stateOf} />
    </svg>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Badges

function AlgoBadges({ kind }: { kind: Kind }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {layersOf(kind).map((a) => {
        const reserve = !KINDS[kind].everyday.includes(a)
        return (
          <Badge key={a} variant="outline" className={cn("font-mono text-[11px]", ALGOS[a].badge, reserve && "border-dashed bg-transparent")}>
            <span className={cn("size-1.5 rounded-full", ALGOS[a].dot)} />
            {a}
            {reserve && <span className="font-sans opacity-75">fallback</span>}
          </Badge>
        )
      })}
    </span>
  )
}

function LevelBadges({ kind }: { kind: Kind }) {
  const { level, protection, fee } = KINDS[kind]
  return (
    <span className="flex flex-wrap gap-1.5">
      <Badge variant="secondary">
        <span className="flex gap-0.5" aria-hidden>
          {[1, 2, 3].map((n) => (
            <span key={n} className={cn("h-2.5 w-1 rounded-full", n <= level ? "bg-emerald-500" : "bg-foreground/15")} />
          ))}
        </span>
        {protection} protection
      </Badge>
      <Badge variant="secondary">
        <CoinsIcon /> {fee}
      </Badge>
    </span>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// The three cards

export function KindPicker({ value, onChange }: { value: P2mrScheme; onChange: (s: P2mrScheme) => void }) {
  const [info, setInfo] = useState<Kind | null>(null)
  return (
    <>
      <fieldset className="@container min-w-0 text-left">
        <legend className="sr-only">Choose protection</legend>
        <div className="grid gap-3 @xl:grid-cols-3">
          {ORDER.map((kind) => {
            const on = value === kind
            return (
              <div
                key={kind}
                className={cn(
                  "group/kind relative flex flex-col overflow-hidden rounded-2xl border bg-background/30 transition-[border-color,box-shadow,background-color] duration-300 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-ring",
                  on ? "border-primary bg-primary/5 shadow-[0_18px_50px_-24px_var(--primary)] ring-1 ring-primary" : "hover:border-foreground/25",
                )}
              >
                <label className="flex flex-1 cursor-pointer flex-col">
                  <input type="radio" name="p2mr-kind" value={kind} checked={on} onChange={() => onChange(kind)} className="sr-only" />
                  <span className="block overflow-hidden border-b">
                    <KindArt kind={kind} className="h-44 transition-transform duration-500 ease-out-expo group-hover/kind:scale-[1.04] @xl:h-auto" />
                  </span>
                  <span className={cn("absolute top-3 right-3 flex size-5 items-center justify-center rounded-full border transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "border-white/70 bg-black/25")}>
                    {on && <CheckIcon className="size-3.5" />}
                  </span>
                  <span className="flex flex-1 flex-col gap-3 p-4">
                    <span className="font-heading text-lg leading-tight font-semibold">{P2MR_SCHEMES[kind].name}</span>
                    <LevelBadges kind={kind} />
                    <span className="text-sm leading-relaxed text-muted-foreground">{KINDS[kind].tagline}</span>
                    <span className="mt-auto pt-1">
                      <AlgoBadges kind={kind} />
                    </span>
                  </span>
                </label>
                <Button type="button" variant="ghost" className="h-10 justify-between rounded-none border-t px-4 text-muted-foreground" onClick={() => setInfo(kind)} aria-label={`Show more about ${P2MR_SCHEMES[kind].name}`}>
                  Show more <ArrowRightIcon className="transition-transform group-hover/kind:translate-x-0.5" />
                </Button>
              </div>
            )
          })}
        </div>
      </fieldset>
      <KindDialog
        kind={info}
        onKind={setInfo}
        onPick={(k) => {
          onChange(k)
          setInfo(null)
        }}
      />
    </>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Show more: one option at a time, compared with the other two

const quantumSpend = (k: Kind) => `${vb(paymentSize(k, "stateful"))}, up to ${vb(paymentSize(k, "stateful", LAST_SMALL))}`
const ROWS: [string, (k: Kind) => string][] = [
  ["Signs every spend", (k) => KINDS[k].everyday.join(" + ")],
  ["Fallback", (k) => (KINDS[k].fallback ? P2MR_SCHEMES[k].pqc : "Not needed")],
  ["Quantum-safe", (k) => (KINDS[k].fallback ? "When you use the fallback" : "On every spend")],
  ["Everyday payment", (k) => vb(paymentSize(k, k === "always" ? "stateful" : "ecc"))],
  [`Payment with SHRINCS, first ${SHRINCS_STATEFUL}`, quantumSpend],
  ["Payment with SHRINCS, after that", (k) => vb(paymentSize(k, "stateless"))],
  ["Reusing an address", (k) => (KINDS[k].fallback ? "Avoid: spending shows its public keys" : "Coins stay protected, but it hurts privacy")],
  ["Best for", (k) => KINDS[k].bestFor],
]

const Heading = ({ title, hint }: { title: string; hint: string }) => (
  <div>
    <h3 className="font-heading text-base font-semibold">{title}</h3>
    <p className="text-xs text-muted-foreground">{hint}</p>
  </div>
)

function KindDialog({ kind, onKind, onPick }: { kind: Kind | null; onKind: (k: Kind | null) => void; onPick: (k: Kind) => void }) {
  // kept across options, so the same scenario can be compared from one to the next
  const [scenario, setScenario] = useState<Scenario>("today")
  const close = (then: () => void) => {
    setScenario("today")
    then()
  }
  const at = kind ? ORDER.indexOf(kind) : 0
  const prev = ORDER[(at + ORDER.length - 1) % ORDER.length]
  const next = ORDER[(at + 1) % ORDER.length]
  return (
    <Dialog open={kind !== null} onOpenChange={(o) => !o && close(() => onKind(null))}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-4xl">
        {kind && (
          <Tabs value={kind} onValueChange={(k) => onKind(k as Kind)} className="min-h-0 flex-1 gap-0">
            <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between sm:pr-12">
              <div className="max-sm:pr-8">
                <DialogTitle className="text-lg">Compare protection</DialogTitle>
                <DialogDescription className="text-xs">Colors match the algorithm badges. A dashed outline is the fallback.</DialogDescription>
              </div>
              <TabsList className="h-10! w-full rounded-xl p-1 sm:w-auto">
                {ORDER.map((k) => (
                  <TabsTrigger key={k} value={k} className="min-w-0 rounded-lg px-1 text-[11px] sm:px-3 sm:text-sm">
                    {P2MR_SCHEMES[k].name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            {ORDER.map((k) => (
              <TabsContent key={k} value={k} className="min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none">
                <KindDetail kind={k} scenario={scenario} onScenario={setScenario} onKind={onKind} />
              </TabsContent>
            ))}
            <div className="flex items-center justify-between gap-2 border-t bg-muted/40 p-3">
              <Button type="button" variant="ghost" onClick={() => onKind(prev)} aria-label={`Previous: ${P2MR_SCHEMES[prev].name}`}>
                <ArrowLeftIcon /> <span className="max-sm:sr-only">{P2MR_SCHEMES[prev].name}</span>
              </Button>
              <Button type="button" onClick={() => close(() => onPick(kind))}>
                <CheckIcon /> Choose {P2MR_SCHEMES[kind].name}
              </Button>
              <Button type="button" variant="ghost" onClick={() => onKind(next)} aria-label={`Next: ${P2MR_SCHEMES[next].name}`}>
                <span className="max-sm:sr-only">{P2MR_SCHEMES[next].name}</span> <ArrowRightIcon />
              </Button>
            </div>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  )
}

function KindDetail({ kind, scenario, onScenario, onKind }: { kind: Kind; scenario: Scenario; onScenario: (s: Scenario) => void; onKind: (k: Kind) => void }) {
  const info = KINDS[kind]
  const out = OUTCOME[kind][scenario]
  const Icon = out.safe ? ShieldCheckIcon : ShieldAlertIcon
  const widest = paymentSize("always", "stateful", LAST_SMALL)
  return (
    <div className="flex animate-row-in flex-col gap-7 p-4 sm:p-6">
      <div className="grid gap-5 md:grid-cols-2 md:items-center">
        <div className="overflow-hidden rounded-2xl border">
          <KindArt kind={kind} scenario={scenario} />
        </div>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2.5">
            <h2 className="font-heading text-2xl leading-tight font-semibold">{P2MR_SCHEMES[kind].name}</h2>
            <LevelBadges kind={kind} />
            <p className="leading-relaxed text-muted-foreground">{info.about}</p>
            <AlgoBadges kind={kind} />
          </div>
          <p>
            <span className="text-muted-foreground">Best for</span> <span className="font-medium">{info.bestFor.toLowerCase()}</span>
          </p>
        </div>
      </div>

      <section className="flex flex-col gap-3">
        <Heading title="What if…" hint="Pick a scenario and watch the picture. It stays selected as you move between options." />
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {(Object.keys(SCENARIOS) as Scenario[]).map((s) => {
            const S = SCENARIOS[s]
            return (
              <Button key={s} type="button" variant="outline" aria-pressed={scenario === s} onClick={() => onScenario(s)} className={cn("h-10 justify-start text-xs", scenario === s && "border-primary bg-primary/10 ring-1 ring-primary dark:border-primary dark:bg-primary/10")}>
                <S.icon /> {S.label}
              </Button>
            )
          })}
        </div>
        <div aria-live="polite" className={cn("flex gap-3 rounded-xl border p-3 transition-colors", out.safe ? "border-emerald-500/40 bg-emerald-500/10" : "border-amber-500/40 bg-amber-500/10")}>
          <Icon className={cn("mt-0.5 size-5 shrink-0", out.safe ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400")} />
          <div>
            <div className="font-medium">{out.title}</div>
            <p className="text-xs leading-relaxed text-muted-foreground">{out.text}</p>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <Heading title="What a payment costs" hint={`Size of an everyday payment: one coin in, change back. ${info.cost}`} />
        <div className="flex flex-col gap-2.5">
          {ORDER.map((k) => {
            const from = paymentSize(k, k === "always" ? "stateful" : "ecc")
            const to = k === "always" ? widest : from
            return (
              <div key={k} className={cn("grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 text-xs transition-opacity sm:grid-cols-[9rem_1fr_8rem]", k !== kind && "opacity-55")}>
                <span className="font-medium">{P2MR_SCHEMES[k].name}</span>
                <div className="relative order-last col-span-2 h-3 overflow-hidden rounded-full bg-muted sm:order-none sm:col-span-1">
                  <div className="absolute inset-y-0 left-0 rounded-full bg-primary/30" style={{ width: `${(to / widest) * 100}%` }} />
                  <div className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: `${(from / widest) * 100}%` }} />
                </div>
                <span className="text-right font-mono tabular-nums">{k === "always" ? `${fmt(Math.ceil(from))}–${vb(to)}` : vb(from)}</span>
              </div>
            )
          })}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <Heading title="Side by side" hint="Click a name to open that option." />
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[38rem] table-fixed text-left text-xs">
            <thead>
              <tr className="border-b">
                <th className="w-[22%] p-3" />
                {ORDER.map((k) => (
                  <th key={k} scope="col" className={cn("p-3 text-sm font-semibold", k === kind && "bg-primary/10")}>
                    <button type="button" onClick={() => onKind(k)} aria-current={k === kind || undefined} className="rounded-sm text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                      {P2MR_SCHEMES[k].name}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map(([what, of]) => (
                <tr key={what} className="border-b align-top last:border-0">
                  <th scope="row" className="p-3 font-normal text-muted-foreground">
                    {what}
                  </th>
                  {ORDER.map((k) => (
                    <td key={k} className={cn("p-3 leading-relaxed", k === kind && "bg-primary/10")}>
                      {of(k)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
