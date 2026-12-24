"use client"
// SHRINCSNET Send: the transaction about to be signed, laid out and checked before it exists: its fields and
// scripts, which one-time SHRINCS keys it takes, how its bytes become the fee, and what the backend does to sign it.

import Link from "next/link"
import { useMemo, useState } from "react"
import { CalculatorIcon, FileSearchIcon, KeyRoundIcon, PenLineIcon } from "lucide-react"
import { hexToBytes } from "@noble/hashes/utils.js"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Bytes, Code, Comb, Explain, LEAF_FILL, Legend, Mini, Reveal, SHRINCS_KEY, SizeBar, TabBar, TechnicalSwitch, fmt, useShrincsUsage, type LeafState, type Part } from "@/components/p2mr-ui"
import { Checklist, StackRun, TxAnatomy, plannedSigParts, type AnatomyInput, type AnatomyOutput, type CheckItem } from "@/components/p2mr-script"
import { shorten } from "@/components/site-header"
import { P2MR_SCHEMES, SHRINCS_STATEFUL, leafFor, p2mrAt, p2mrModes, p2mrWitnessParts, p2mrWitnessSize, shrincsSeedLabel, type P2mrMode, type P2mrScheme } from "@/lib/p2mr"
import { SL_SIGNATURE_SIZE } from "@/lib/shrincs"
import { RBF_SEQUENCE, dustLimit, isDataScript, type TxPlan } from "@/lib/tx"
import { cn } from "@/lib/utils"
import { CHAINS, deriveAddress, type Account, type Chain, type Snapshot } from "@/lib/wallet"

const varint = (n: number) => (n < 0xfd ? 1 : 3)
const MODE_LABEL: Record<P2mrMode, string> = { stateful: "SHRINCS stateful", stateless: "SHRINCS stateless", ecc: "Everyday leaf" }
const keyLabel = (c: number | null, mode: P2mrMode, hybrid: boolean) =>
  mode === "ecc" ? "Everyday leaf" : `${hybrid ? "Hybrid" : "SHRINCS"} ${c === null || c >= SHRINCS_STATEFUL ? "stateless" : `key #${c}`}`

const eccKeys = (scheme: P2mrScheme) => `${P2MR_SCHEMES[scheme].ecc} key${scheme === "double" ? "s" : ""}`

export function ShrincsSigning({ chain, snap, account, plan, mode, rate }: { chain: Chain; snap: Snapshot; account: Account; plan: TxPlan | null; mode: P2mrMode; rate: number }) {
  const keys = account.p2mr!
  const scheme = keys.scheme
  const hybrid = scheme === "waystone"
  const reserved = account.shrincsUsed ?? 0
  const usage = useShrincsUsage(chain, snap, keys.shrincs)
  const onChainNext = usage ? Math.max(-1, ...usage.counters.keys()) + 1 : 0
  // the backend's rule (lib/server/wallets reserveShrincs): past everything reserved, and past everything on chain
  const start = Math.max(reserved, onChainNext)
  const inputs = useMemo(() => (plan?.inputs ?? []).map((coin) => ({ coin, tree: p2mrAt(keys, account.xpub, coin.change, coin.index) })), [plan, keys, account.xpub])
  const n = inputs.length
  const counterOf = (i: number) => (mode === "stateful" ? start + i : null)
  const stateful = (c: number | null) => c !== null && c < SHRINCS_STATEFUL
  const [tab, setTab] = useState("preview")

  // bytes → weight → vsize → fee, exactly as the signed tx will be (the planner sizes every input at one counter)
  const outBytes = (plan?.outputs ?? []).reduce((s, o) => s + 8 + varint(o.script.length) + o.script.length, 0)
  const base = 4 + varint(n) + 41 * n + varint(plan?.outputs.length ?? 0) + outBytes + 4
  const witnessFor = (m: P2mrMode) => inputs.map((_, i) => p2mrWitnessSize(scheme, m, m === "stateful" ? start + i : 0))
  const sizeFor = (m: P2mrMode) => {
    const weight = base * 4 + 2 + witnessFor(m).reduce((a, b) => a + b, 0)
    return { weight, vsize: Math.ceil(weight / 4) }
  }
  const exact = sizeFor(mode)
  const witness = witnessFor(mode)
  const witnessSum = witness.reduce((a, b) => a + b, 0)
  const leftAfter = Math.max(0, SHRINCS_STATEFUL - start - (mode === "stateful" ? n : 0))
  const path = `${mode === "ecc" ? P2MR_SCHEMES[scheme].ecc : P2MR_SCHEMES[scheme].pqc} leaf`

  return (
    <Card>
      <CardHeader>
        <CardTitle>Signing preview</CardTitle>
        <CardDescription>
          {P2MR_SCHEMES[scheme].name} wallet, signing through the {path}. It follows the form as you type; nothing is signed until you review.
        </CardDescription>
        <CardAction>
          <TechnicalSwitch />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Mini label="Inputs to sign" value={n || "—"} sub={n ? `${fmt(witnessSum)} B of witness` : "no coins picked yet"} />
          <Mini
            label="One-time keys used"
            value={mode !== "stateful" ? "none" : n === 0 ? "—" : stateful(start) ? `#${start}${n > 1 ? `–#${Math.min(start + n - 1, SHRINCS_STATEFUL - 1)}` : ""}` : "stateless"}
            sub={mode === "stateful" ? "one per input" : mode === "stateless" ? "stateless needs none" : "the everyday leaf signs"}
          />
          <Mini label="Stateful keys left" value={`${leftAfter} / ${SHRINCS_STATEFUL}`} sub="after this transaction" tone={leftAfter < 10 ? "warn" : undefined} />
          <Mini label="Fee" value={plan ? `${fmt(plan.fee)} sat` : "—"} sub={plan ? `${(plan.fee / exact.vsize).toFixed(2)} sat/vB · ${fmt(exact.vsize)} vB` : "complete the form"} />
        </div>

        <Tabs value={tab} onValueChange={setTab} className="gap-4">
          <TabBar
            tabs={[
              { value: "preview", label: "Preview", icon: FileSearchIcon },
              { value: "signing", label: "Signing", icon: PenLineIcon },
              { value: "fee", label: "Fee", icon: CalculatorIcon },
              { value: "keys", label: "Keys & budget", icon: KeyRoundIcon },
            ]}
          />
          <TabsContent value="preview">
            {plan ? <Preview chain={chain} snap={snap} account={account} plan={plan} mode={mode} inputs={inputs} witness={witness} start={start} exactVsize={exact.vsize} /> : <Empty />}
          </TabsContent>
          <TabsContent value="signing">
            <Signing mode={mode} account={account} n={n} start={start} first={inputs[0]?.tree} />
          </TabsContent>
          <TabsContent value="fee">
            {plan ? (
              <Fee plan={plan} scheme={scheme} mode={mode} rate={rate} base={base} witness={witness} exact={exact} sizeFor={sizeFor} reserved={reserved} label={(i) => keyLabel(counterOf(i), mode, hybrid)} tone={(i) => (mode === "ecc" ? "ecc" : stateful(counterOf(i)) ? "sf" : "sl")} />
            ) : (
              <Empty />
            )}
          </TabsContent>
          <TabsContent value="keys">
            <Budget account={account} usage={usage} mode={mode} n={n} start={start} reserved={reserved} onChainNext={onChainNext} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}

const Empty = () => <p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">Add a recipient and an amount: the transaction appears here as soon as it can be built.</p>

type PlannedInput = { coin: TxPlan["inputs"][number]; tree: ReturnType<typeof p2mrAt> }

// ---------------------------------------------------------------------------------------------------------------
// Preview: the pre-flight checks, then the transaction field by field

function Preview({ chain, snap, account, plan, mode, inputs, witness, start, exactVsize }: { chain: Chain; snap: Snapshot; account: Account; plan: TxPlan; mode: P2mrMode; inputs: PlannedInput[]; witness: number[]; start: number; exactVsize: number }) {
  const scheme = account.p2mr!.scheme
  const hybrid = scheme === "waystone"
  const n = inputs.length
  const own = new Map(snap.addresses.map((a) => [a.address, a]))
  const inSum = inputs.reduce((s, { coin }) => s + coin.value, 0)
  const outSum = plan.outputs.reduce((s, o) => s + o.amount, 0)
  const sent = plan.outputs.filter((o) => o.kind === "recipient").reduce((s, o) => s + o.amount, 0)
  const change = plan.outputs.find((o) => o.kind === "change")
  const changeAt = change?.address ? own.get(change.address) : undefined
  const mine = inputs.every(({ coin }) => deriveAddress(account, coin.change, coin.index, CHAINS[chain].family).address === coin.address)
  const dusty = plan.outputs.filter((o) => !isDataScript(o.script) && o.amount < dustLimit(o.script))
  const unconfirmed = inputs.filter(({ coin }) => coin.height <= 0).length
  const overflow = mode === "stateful" ? Math.max(0, start + n - SHRINCS_STATEFUL) : 0
  const checks: CheckItem[] = [
    { ok: inSum - outSum === plan.fee, title: "Inputs − outputs = fee", detail: `${fmt(inSum)} − ${fmt(outSum)} = ${fmt(inSum - outSum)} sat. Nothing else leaves the wallet.` },
    {
      ok: sent > 0 && plan.fee > sent * 0.1 ? "warn" : true,
      title: `Fee: ${(plan.fee / exactVsize).toFixed(2)} sat/vB`,
      detail: sent > 0 ? `${fmt(plan.fee)} sat, ${((plan.fee / sent) * 100).toFixed(plan.fee / sent < 0.01 ? 3 : 1)}% of what you send.` : `${fmt(plan.fee)} sat.`,
    },
    { ok: mine, title: "Every input is this wallet's", detail: mine ? "Each coin's Merkle root, rebuilt here from its BIP 32 path, matches its address." : "A coin's address doesn't match the root rebuilt from its path: don't sign." },
    {
      ok: !change || !!changeAt,
      title: change ? "Change comes back to you" : "No change output",
      detail: change ? (changeAt ? `${fmt(change.amount)} sat to your change address #${changeAt.index}.` : "The change address isn't one this wallet knows.") : "The coins cover the amount and the fee exactly.",
    },
    mode === "ecc"
      ? { ok: "warn", title: "Not post-quantum", detail: `The everyday leaf makes ${n === 1 ? "this address's" : "these addresses'"} ${eccKeys(scheme)} public. Don't receive there again.` }
      : { ok: true, title: "Post-quantum on every input", detail: hybrid ? "P-521 and SHRINCS both sign: forging takes breaking both." : scheme !== "tapscript" ? "secp256k1, P-521 and SHRINCS all sign: forging takes breaking all three." : "Only hash-based SHRINCS signatures unlock these coins." },
    ...(mode === "stateful"
      ? [
          overflow
            ? { ok: "warn" as const, title: "Not enough stateful keys", detail: `${overflow} input${overflow === 1 ? "" : "s"} will sign statelessly (${fmt(SL_SIGNATURE_SIZE)} B each): the fee above was planned without that.` }
            : { ok: true, title: `One-time keys #${start}${n > 1 ? `–#${start + n - 1}` : ""} are free`, detail: "Never used on chain and never reserved. They're written down as used before signing." },
        ]
      : []),
    ...(dusty.length ? [{ ok: false, title: "An output is below the dust limit", detail: "Nodes won't relay it." }] : []),
    ...(unconfirmed ? [{ ok: "warn" as const, title: "Spends unconfirmed coins", detail: `${unconfirmed} input${unconfirmed === 1 ? " is" : "s are"} still in the mempool: this transaction waits for ${unconfirmed === 1 ? "it" : "them"}.` }] : []),
  ]
  const anatomyInputs: AnatomyInput[] = inputs.map(({ coin, tree }, i) => {
    const c = mode === "stateful" ? start + i : null
    const leaf = leafFor(tree, mode)
    return {
      txid: coin.txid,
      vout: coin.vout,
      sequence: RBF_SEQUENCE,
      amount: coin.value,
      address: coin.address,
      tag: `${coin.change ? "change" : "receive"} #${coin.index}`,
      spk: tree.script,
      witness: { label: keyLabel(c, mode, hybrid), pq: mode !== "ecc", version: leaf.version, script: leaf.script, control: leaf.control, sigParts: plannedSigParts(scheme, mode, c ?? 0) },
      witnessBytes: witness[i],
      href: `/utxos/${coin.txid}:${coin.vout}`,
    }
  })
  const anatomyOutputs: AnatomyOutput[] = plan.outputs.map((o) => {
    const a = o.address ? own.get(o.address) : undefined
    return { amount: o.amount, script: o.script, address: o.address, tag: o.kind === "change" ? `your change${a ? ` #${a.index}` : ""}` : o.kind === "data" ? "data" : a ? "to yourself" : "recipient", href: a ? `/addresses/${o.address}` : undefined }
  })
  const bad = checks.filter((c) => c.ok === false).length
  const warn = checks.filter((c) => c.ok === "warn").length
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-medium">Pre-flight checks</h3>
          <span className={cn("text-xs", bad ? "text-destructive" : warn ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")}>
            {bad ? `${bad} failed` : warn ? `${checks.length - warn} passed · ${warn} to look at` : `all ${checks.length} passed`}
          </span>
        </div>
        <Checklist items={checks} />
      </section>
      <section className="flex flex-col gap-2">
        <div>
          <h3 className="text-sm font-medium">The transaction, field by field</h3>
          <p className="text-xs text-muted-foreground">Open an input or an output to read its script as opcodes. The witnesses are what signing will produce.</p>
        </div>
        <TxAnatomy chain={chain} version={2} lockTime={CHAINS[chain].replayLockTime ?? snap.height} inputs={anatomyInputs} outputs={anatomyOutputs} signed={false} />
        <p className="text-xs text-muted-foreground">Outputs are shuffled when the transaction is built, so the change isn&apos;t always last.</p>
      </section>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Signing: what happens between "Sign here" and a broadcastable transaction

function Signing({ mode, account, n, start, first }: { mode: P2mrMode; account: Account; n: number; start: number; first?: PlannedInput["tree"] }) {
  const scheme = account.p2mr!.scheme
  const hybrid = scheme === "waystone"
  const leaf = first && leafFor(first, mode)
  const sigs = p2mrWitnessParts(scheme, mode, 0).items.length
  const steps: { title: string; body: React.ReactNode; more?: React.ReactNode; where: "browser" | "backend" | "network" }[] = [
    {
      where: "browser",
      title: "Build the unsigned transaction",
      body: "A PSBT with the inputs, the outputs and each coin's BIP 32 path. It holds no keys.",
      more: "The path tells the signer which address each coin belongs to, so it can rebuild that address's leaves and check them against the coin.",
    },
    {
      where: "backend",
      title: "Check every input against the chain",
      body: (
        <>
          Each coin must be this wallet&apos;s P2MR output, <Code>OP_2 &lt;root&gt;</Code> rebuilt from its path, holding the amount the PSBT claims.
        </>
      ),
      more: "A signature commits to the amounts it spends. A PSBT that lied about them could otherwise turn the difference into fee.",
    },
    ...(mode === "stateful"
      ? [
          {
            where: "backend" as const,
            title: `Reserve ${n > 1 ? `${n} one-time keys` : "a one-time key"}, from #${start}`,
            body: "The next free counter is stored in the database before anything is signed.",
            more: "Order matters: if the process dies after signing but before saving, the same key could sign twice, and two signatures from one WOTS+C key leak enough to forge a third. Saving first means a failure only wastes keys.",
          },
        ]
      : []),
    {
      where: "backend",
      title: "Hash what is being signed",
      body: sigs > 1 ? "The BIP 341/342 TapSighash: one message per signature, as each key type signs its own version." : "One message per input: the BIP 341/342 TapSighash.",
      more: (
        <>
          It covers the whole transaction, every spent amount and locking script, and the hash of the leaf being revealed, with {sigs > 1 ? "the key type's own" : ""} key_version {sigs === 1 && <Code>0x{(leaf?.keyVersion ?? 0).toString(16).padStart(2, "0")}</Code>} and{" "}
          {leaf?.hashType ? "SIGHASH_ALL" : "SIGHASH_DEFAULT"}. Change one output and every signature breaks.
        </>
      ),
    },
    {
      where: "backend",
      title: mode === "ecc" ? `Sign with the ${eccKeys(scheme)}` : scheme !== "tapscript" && !hybrid ? "Sign three times: secp256k1, P-521 and SHRINCS" : hybrid ? "Sign twice: P-521, then SHRINCS" : `Sign with SHRINCS${mode === "stateless" ? ", statelessly" : ""}`,
      body:
        mode === "ecc"
          ? `This address's own ${eccKeys(scheme)} sign${sigs > 1 ? "" : "s"} the message. Small, but ${sigs > 1 ? "the keys become public and aren't" : "the key becomes public and isn't"} post-quantum.`
          : hybrid
            ? "The address's P-521 key signs the message (e, 132 B). SHRINCS then signs the message together with e."
            : mode === "stateless"
              ? "FORS picks leaves from the message hash and a 5-layer hypertree certifies them. Slow to make, no counter needed."
              : "The counter's one-time key makes a WOTS+C signature (512 B); the auth path of hashes ties that key to sf_root.",
      more:
        mode === "ecc"
          ? "An elliptic-curve public key lets a large enough quantum computer derive the private key. Hidden inside the leaf it was safe; once revealed, any coins still at this address are exposed."
          : hybrid
            ? "Because SHRINCS covers e, neither signature can be swapped for another: a forger has to break both algorithms."
            : "The secret is rebuilt from the BIP 39 seed with HMAC-SHA512 for this one signature. It never reaches the browser.",
    },
    { where: "backend", title: "Verify its own work", body: "Every signature is checked against the public key before it leaves the backend. A wrong one is never handed out." },
    { where: "network", title: "Witness written, ready to broadcast", body: `Each input gets its signature${sigs > 1 ? "s" : ""}, the leaf script and the control block. You see the signed transaction and decide whether to send it.` },
  ]
  const WHERE = { browser: "this browser", backend: "the backend", network: "you, then the network" }
  return (
    <div className="flex flex-col gap-5">
      <ol className="flex flex-col">
        {steps.map((st, i) => (
          <li key={st.title} className="relative flex gap-3 pb-5 last:pb-0">
            {i < steps.length - 1 && <span className="absolute top-7 bottom-0 left-3 w-px bg-border" />}
            <span className="z-10 flex size-6 shrink-0 items-center justify-center rounded-full border bg-card text-xs font-semibold">{i + 1}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-sm font-medium">{st.title}</span>
                <span className="text-[11px] text-muted-foreground">{WHERE[st.where]}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">{st.body}</p>
              {st.more && <Explain label="Why">{st.more}</Explain>}
            </div>
          </li>
        ))}
      </ol>
      {leaf && (
        <Reveal title="How a node will check it" hint="the leaf script, run on its stack">
          <StackRun script={leaf.script} version={leaf.version} />
        </Reveal>
      )}
      <p className="text-xs text-muted-foreground">
        After broadcasting, the transaction&apos;s page in{" "}
        <Link href="/transactions" className="underline underline-offset-2">
          Transactions
        </Link>{" "}
        rebuilds every proof and re-checks every signature from the chain&apos;s copy.
      </p>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Fee: from bytes to weight to vbytes to sats

function Fee({ plan, scheme, mode, rate, base, witness, exact, sizeFor, reserved, label, tone }: { plan: TxPlan; scheme: P2mrScheme; mode: P2mrMode; rate: number; base: number; witness: number[]; exact: { weight: number; vsize: number }; sizeFor: (m: P2mrMode) => { weight: number; vsize: number }; reserved: number; label: (i: number) => string; tone: (i: number) => Part["tone"] }) {
  const n = witness.length
  const witnessSum = witness.reduce((a, b) => a + b, 0)
  const parts: Part[] = [
    { label: "everything but witnesses ×4", size: base * 4, tone: "op", note: `${fmt(base)} B: version, ${n} input${n === 1 ? "" : "s"} (41 B each), ${plan.outputs.length} output${plan.outputs.length === 1 ? "" : "s"}, lock time` },
    { label: "segwit marker + flag", size: 2, tone: "type" },
    ...witness.map((w, i): Part => ({ label: `input #${i} witness`, size: w, tone: tone(i), note: label(i) })),
  ]
  const max = sizeFor("stateless").vsize
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">What the fee pays for</h3>
        <SizeBar parts={parts} className="h-4" />
        <Legend parts={parts} />
        <p className="text-xs text-muted-foreground">
          The bar is weight, not bytes: witness bytes count a quarter of the rest. That discount is what makes a {fmt(witness[0] ?? 0)}-byte post-quantum witness cost {fmt(Math.ceil((witness[0] ?? 0) / 4))} vB.
        </p>
      </section>
      <Reveal title="The arithmetic" hint={`${fmt(exact.vsize)} vB → ${fmt(plan.fee)} sat`}>
        <div className="grid gap-1 font-mono text-xs">
          <span>
            weight = 4 × {fmt(base)} + 2 + {fmt(witnessSum)} = {fmt(exact.weight)} WU
          </span>
          <span>
            vsize = ⌈{fmt(exact.weight)} / 4⌉ = {fmt(exact.vsize)} vB
          </span>
          <span>
            fee = {fmt(plan.fee)} sat → {(plan.fee / exact.vsize).toFixed(2)} sat/vB{rate > 0 && ` (asked: ${rate} sat/vB)`}
          </span>
        </div>
        {plan.vsize !== exact.vsize && (
          <p className="text-xs text-muted-foreground">
            The planner sizes every witness two keys ahead (#{reserved + 2}), in case another signature takes the next ones first: {fmt(plan.vsize)} vB. With the exact keys it&apos;s {fmt(exact.vsize)} vB, and since the
            fee is fixed when planning, this one pays {plan.vsize > exact.vsize ? "slightly more" : "slightly less"} per vbyte than asked.
          </p>
        )}
      </Reveal>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">The same coins through each path</h3>
        {p2mrModes(scheme).map((m) => {
          const sz = sizeFor(m)
          return (
            <div key={m} className={cn("grid grid-cols-[8.5rem_1fr_auto] items-center gap-3 rounded-lg px-2 py-1.5 text-xs", m === mode && "bg-muted/50")}>
              <span className={cn(m === mode && "font-semibold")}>
                {MODE_LABEL[m]}
                {m === mode && <span className="ml-1 font-normal text-muted-foreground">· chosen</span>}
              </span>
              <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                <div className={cn("h-full rounded-full", m === "ecc" ? "bg-amber-500" : m === "stateless" ? "bg-violet-600" : "bg-fuchsia-500", m !== mode && "opacity-50")} style={{ width: `${(sz.vsize / max) * 100}%` }} />
              </div>
              <span className="font-mono tabular-nums">
                {fmt(sz.vsize)} vB{rate > 0 && ` · ${fmt(Math.ceil(rate * sz.vsize))} sat`}
              </span>
            </div>
          )
        })}
        <p className="text-xs text-muted-foreground">Pick the path in &quot;Sign with&quot;, beside the form.</p>
      </section>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Keys & budget: the wallet's one SHRINCS key and its 65 one-time keys

function Budget({ account, usage, mode, n, start, reserved, onChainNext }: { account: Account; usage: ReturnType<typeof useShrincsUsage>; mode: P2mrMode; n: number; start: number; reserved: number; onChainNext: number }) {
  const keys = account.p2mr!
  const state = (c: number): LeafState => (usage?.counters.has(c) ? "chain" : mode === "stateful" && c >= start && c < start + n ? "this" : c < start ? "reserved" : "free")
  const counts = Array.from({ length: SHRINCS_STATEFUL }, (_, c) => state(c)).reduce<Record<string, number>>((m, st) => ({ ...m, [st]: (m[st] ?? 0) + 1 }), {})
  const [picked, setPicked] = useState<number | null>(null)
  const focus = picked ?? Math.min(mode === "stateful" && n ? start : Math.max(start - 1, 0), SHRINCS_STATEFUL - 1)
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs leading-relaxed text-muted-foreground">
        One SHRINCS key signs for every address of the wallet. It holds {SHRINCS_STATEFUL} small one-time keys, handed out in order, and a stateless mode for when they run out.
      </p>
      <div className="rounded-xl border bg-muted/20 p-3">
        <div className="overflow-x-auto">
          <Comb state={state} selected={focus} onSelect={setPicked} />
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {(
            [
              ["chain", "used on chain"],
              ["reserved", "reserved, never broadcast: skipped"],
              ["this", "this transaction"],
              ["free", "free"],
            ] as const
          ).map(([st, label]) => (
            <li key={st} className="flex items-center gap-1.5">
              <svg className="size-3" viewBox="0 0 10 10" aria-hidden>
                <rect x={1} y={1} width={8} height={8} rx={2} strokeWidth={1.5} className={LEAF_FILL[st]} />
              </svg>
              {label} <span className="font-mono text-muted-foreground">{counts[st] ?? 0}</span>
            </li>
          ))}
        </ul>
      </div>
      {!usage && <p className="text-xs text-muted-foreground">Reading this wallet&apos;s spends from the chain…</p>}
      {usage?.error && <p className="text-xs text-destructive">Couldn&apos;t read the chain: {usage.error}. The backend still checks it before signing.</p>}
      <div className="flex flex-col gap-2">
        <Explain label="Why can each key sign only once?">
          A one-time signature reveals part of its secret key, chosen by the message. One signature shows too little to forge another; two different messages from the same key show enough. So the backend starts at
          the larger of what it reserved (#{reserved}) and one past the highest the chain shows (#{onChainNext}): #{start}.
        </Explain>
        <Explain label="Why do later keys cost more?">
          Key #c hangs c + 1 levels down the comb, and every level adds a 16-byte hash to its auth path: #0 is 548 B, the last is about 1.5 kB. Past them SHRINCS signs statelessly, {fmt(SL_SIGNATURE_SIZE)} B, with no state to
          keep.{usage && usage.stateless.length > 0 && ` This key has signed ${usage.stateless.length} stateless spend${usage.stateless.length === 1 ? "" : "s"} so far.`}
        </Explain>
      </div>
      <Reveal title="The SHRINCS public key" hint={`${shorten(keys.shrincs, 8)} · 48 B`}>
        <Bytes bytes={hexToBytes(keys.shrincs)} parts={SHRINCS_KEY} />
        <p className="text-xs text-muted-foreground">
          The same 48 bytes sit in the SHRINCS leaf of every address. The secret is HMAC-SHA512 of the BIP 39 seed with <Code>Gorilla/{shrincsSeedLabel(keys.scheme)} {account.path}</Code>: made on the backend when signing, never stored
          apart from the seed.
        </p>
      </Reveal>
      {keys.p521 && (
        <Reveal title="The P-521 account key" hint={`${shorten(keys.p521, 8)} · 66 B`}>
          <code className="block rounded-lg bg-background/60 p-2 font-mono text-[11px] leading-relaxed break-all text-amber-600 dark:text-amber-400">{keys.p521}</code>
          <p className="text-xs text-muted-foreground">
            Each address derives its own child key from this one: it goes in {keys.scheme === "always" ? "the address's leaf, next to the SHRINCS key" : "both of the address's leaves"}.
          </p>
        </Reveal>
      )}
    </div>
  )
}
