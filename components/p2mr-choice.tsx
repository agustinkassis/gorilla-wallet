"use client"

// "Choose protection": the kind of Hashstone wallet a SHRINCSNET account is, asked once by the gate.
import { CheckIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { P2MR_SCHEMES, SHRINCS_STATEFUL, p2mrModes, p2mrWitnessSize, type P2mrMode, type P2mrScheme } from "@/lib/p2mr"
import { cn } from "@/lib/utils"

/** vbytes of a one-input payment with change: 137 B outside the witness, ×4, plus the witness and its two marker bytes */
const paymentSize = (scheme: P2mrScheme, mode: P2mrMode, used = 0) => (137 * 4 + 2 + p2mrWitnessSize(scheme, mode, used)) / 4
const lowest = paymentSize("tapscript", "ecc")
const times = (mode: P2mrMode, used?: number) => Math.round(paymentSize("always", mode, used) / lowest)

const KINDS: { scheme: P2mrScheme; recommended?: boolean; text: string; fee: string }[] = [
  {
    scheme: "double",
    recommended: true,
    text: "secp256k1 + P-521 on everyday spends. Adds SHRINCS as a fallback when needed.",
    fee: `About ${Math.round((paymentSize("double", "ecc") / lowest - 1) * 10) * 10}% higher fee than Lowest fee.`,
  },
  { scheme: "tapscript", text: "Single protection for everyday spends (secp256k1). Adds SHRINCS as a fallback when needed.", fee: "The smallest transactions." },
  {
    scheme: "always",
    text: "Triple protection on every spend (secp256k1 + P-521 + SHRINCS), from day one. Stays protected even if your public keys are leaked. For coins you rarely move.",
    fee: `About ${times("stateful")}× the fee at first, up to ${times("stateful", SHRINCS_STATEFUL - 1)}× as its ${SHRINCS_STATEFUL} small signatures are used, then ${times("stateless")}×.`,
  },
]
export const DEFAULT_KIND = KINDS[0].scheme

export function KindPicker({ value, onChange }: { value: P2mrScheme; onChange: (s: P2mrScheme) => void }) {
  return (
    <fieldset className="flex flex-col gap-3 text-left">
      <legend className="mb-1 text-base font-semibold">Choose protection</legend>
      <p className="text-sm text-muted-foreground">SHRINCS is a quantum-safe signature. It protects your coins if standard signatures are ever cracked, for example by a quantum computer.</p>
      {KINDS.map(({ scheme, recommended, text, fee }) => {
        const on = value === scheme
        return (
          <label
            key={scheme}
            className={cn(
              "flex cursor-pointer gap-3 rounded-xl border p-3 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring",
              on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-foreground/30",
            )}
          >
            <input type="radio" name="p2mr-kind" value={scheme} checked={on} onChange={() => onChange(scheme)} className="sr-only" />
            <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40")}>
              {on && <CheckIcon className="size-3" />}
            </span>
            <span className="flex flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                {P2MR_SCHEMES[scheme].name}
                {recommended && <Badge variant="secondary">Recommended</Badge>}
              </span>
              <span className="text-xs leading-relaxed text-muted-foreground">{text}</span>
              <span className="text-xs text-muted-foreground">{fee}</span>
            </span>
          </label>
        )
      })}
      {p2mrModes(value).includes("ecc") && <p className="text-xs text-muted-foreground">Everyday spends show that address&apos;s public keys: don&apos;t reuse addresses, and keep the account key private.</p>}
      <p className="text-xs text-muted-foreground">
        You can&apos;t change this choice after the wallet is enabled. If these recovery words already have a SHRINCSNET wallet, pick the same kind to find its coins (Lowest fee was called HashCover). Hashstone, P2MR and
        SHRINCS are still drafts.
      </p>
    </fieldset>
  )
}
