"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { ArrowLeftIcon, ArrowLeftRightIcon, BracesIcon, CopyIcon, ExternalLinkIcon, KeyRoundIcon, ListChecksIcon, NetworkIcon } from "lucide-react"
import { bytesToHex } from "@noble/hashes/utils.js"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Bytes, Checks, Code, Comb, Explain, LEAF_HASH_NOTE, Legend, MerkleDiagram, Mini, Reveal, SizeBar, TabBar, TechnicalSwitch, eq, fmt, leafPreimage, shrincsParts, type Check, type MerkleLeaf, type Part } from "@/components/p2mr-ui"
import { PathBadge, ScriptView, StackRun, TxAnatomy, controlParts, type AnatomyInput } from "@/components/p2mr-script"
import { copy, shorten } from "@/components/site-header"
import { UnitLabel, useUnit } from "@/components/units"
import { useWallet } from "@/components/wallet-provider"
import { api } from "@/lib/api"
import { SHRINCS_STATEFUL, p2mrSighash, readP2mrWitness, sighashTx, verifyP2mrWitness, witnessSize, type P2mrLeafKind, type P2mrWitness } from "@/lib/p2mr"
import { SL_SIGNATURE_SIZE } from "@/lib/shrincs"
import { addressFor, parseTxHex } from "@/lib/tx"
import { cn } from "@/lib/utils"
import { CHAINS, formatAmount, type Chain, type Snapshot } from "@/lib/wallet"

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

// ---------------------------------------------------------------------------------------------------------------
// What each kind of revealed leaf is, whoever's wallet made it

type KindCopy = { title: string; alg: string; pq: boolean; wallet: string; leaf: string; note: string }
const KIND: Record<P2mrLeafKind, KindCopy> = {
  secp256k1: {
    title: "secp256k1 leaf",
    alg: "Schnorr · secp256k1 (BIP 340)",
    pq: false,
    wallet: "Lowest fee",
    leaf: "0xc0 · tapscript",
    note: "A plain tapscript leaf: cheap, but its key is now public, and a quantum computer that sees a key can forge its signatures.",
  },
  hashcover: {
    title: "SHRINCS leaf",
    alg: "OP_CHECKSHRINCS (0xd2)",
    pq: true,
    wallet: "Lowest fee",
    leaf: "0xc0 · tapscript",
    note: "Hashstone's opcode checks a SHRINCS signature inside an ordinary tapscript leaf, with context \"bitcoin/tapscript\" and key_version 0x03.",
  },
  double: {
    title: "secp256k1 + P-521 leaf",
    alg: "Schnorr · secp256k1 and P-521",
    pq: false,
    wallet: "Double protection",
    leaf: "0xc0 · tapscript",
    note: "Two signatures, one per curve: forging takes breaking both. Not post-quantum, and both keys are now public.",
  },
  triple: {
    title: "SHRINCS leaf",
    alg: "secp256k1 + P-521 + SHRINCS",
    pq: true,
    wallet: "Always SHRINCS / Double protection",
    leaf: "0xc0 · tapscript",
    note: "Three independent signatures, over the same transaction: secp256k1, P-521 and SHRINCS. Forging this spend takes breaking all three.",
  },
  p521tap: {
    title: "P-521 leaf",
    alg: "Schnorr · P-521",
    pq: false,
    wallet: "Hashstone",
    leaf: "0xc0 · tapscript",
    note: "A 66-byte key in tapscript: Hashstone's P-521. Much harder to break than secp256k1, but not post-quantum.",
  },
  p521: {
    title: "P-521 leaf",
    alg: "Schnorr · P-521",
    pq: false,
    wallet: "Waystone",
    leaf: "0xc4 · ECC",
    note: "The ECC leaf version. P-521 is much harder to break than secp256k1, but it isn't post-quantum, and SHRINCSNET's Tripwire would disable every 0xc4 spend.",
  },
  shrincs: {
    title: "SHRINCS leaf",
    alg: "OP_CHECKSIG · key type 0x01",
    pq: true,
    wallet: "SHRINCS-only key",
    leaf: "0xc2 · PQC",
    note: "In the PQC leaf version OP_CHECKSIG reads a key type prefix: 0x01 is SHRINCS. The hash type byte is mandatory here.",
  },
  hybrid: {
    title: "Hybrid leaf",
    alg: "OP_CHECKSIG · key type 0x03",
    pq: true,
    wallet: "Waystone",
    leaf: "0xc2 · PQC",
    note: "Key type 0x03: P-521 signs the message, then SHRINCS signs the message together with that P-521 signature. Forging it takes breaking both.",
  },
  unknown: { title: "Unknown leaf", alg: "not read here", pq: false, wallet: "—", leaf: "unknown", note: "A leaf this page doesn't decode: its Merkle proof is still checked below." },
}

const pathLabel = (w: P2mrWitness) =>
  w.counter === undefined ? KIND[w.kind].title : w.counter === null ? `${KIND[w.kind].title} · stateless` : `${KIND[w.kind].title} · #${w.counter}`

/** The signature's fields: SHRINCS's from its counter (one opaque part if it isn't this wallet's structure) */
function sigParts(w: P2mrWitness): Part[] {
  const { sigs } = w
  const shrincs = (): Part[] => {
    const parts = shrincsParts(w.counter ?? null)
    return parts.reduce((n, p) => n + p.size, 0) === sigs.shrincs!.length ? parts : [{ label: "SHRINCS signature", size: sigs.shrincs!.length, tone: "sf" }]
  }
  const hashType: Part[] = w.sig.length > (sigs.schnorr?.length ?? 0) + (sigs.p521?.length ?? 0) + (sigs.shrincs?.length ?? 0)
    ? [{ label: "hash type", size: 1, tone: "type", note: `0x${w.hashType.toString(16).padStart(2, "0")}${w.hashType === 1 ? ", SIGHASH_ALL" : ""}` }]
    : []
  const p521: Part[] = sigs.p521 ? [{ label: "P-521 signature", size: 132, tone: "ecc", note: w.kind === "hybrid" ? "e = P521(m)" : "R.x ‖ s, 66 B each" }] : []
  if (w.version === 0xc0 && w.kind !== "unknown") {
    // one witness item per signature, each with a hash type of its own if it isn't the default
    const type = (t = 0): Part[] => (t ? [{ label: "hash type", size: 1, tone: "type", note: `0x${t.toString(16).padStart(2, "0")}` }] : [])
    return [
      ...(sigs.shrincs ? [...shrincs(), ...type(w.hashTypes.shrincs)] : []),
      ...(sigs.p521 ? [...p521, ...type(w.hashTypes.p521)] : []),
      ...(sigs.schnorr ? [{ label: "secp256k1 signature", size: 64, tone: "ecc" as const, note: "R.x ‖ s" }, ...type(w.hashTypes.secp256k1)] : []),
    ]
  }
  if (w.kind === "unknown") return [{ label: "signature", size: w.sig.length, tone: "op" }]
  return [...p521, ...(sigs.shrincs ? shrincs() : []), ...hashType]
}

// ---------------------------------------------------------------------------------------------------------------
// Loading: the tx, the outputs it spends (for the signature message and the root check), every signature checked

type Spent = { amount: bigint; script: Uint8Array }
type InputView = {
  index: number
  prevTxid: string
  vout: number
  coinbase: boolean
  sequence: number
  scriptSig: number
  /** serialized witness bytes, item count and length prefixes included (0: none) */
  witnessLen: number
  spent?: Spent
  address?: string
  w: P2mrWitness | null
  msg?: Uint8Array
  /** why the signature message couldn't be made */
  msgError?: string
  valid?: ReturnType<typeof verifyP2mrWitness>
}
type Loaded = {
  hex: string
  size: number
  base: number
  version: number
  lockTime: number
  inputs: InputView[]
  outputs: { script: Uint8Array; amount: bigint; address?: string }[]
}

function useTx(chain: Chain, txid: string) {
  const [state, setState] = useState<{ key: string; data?: Loaded; error?: string } | null>(null)
  const key = `${chain}:${txid}`
  useEffect(() => {
    let off = false
    ;(async () => {
      if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error("Not a transaction id")
      const { [txid]: hex } = await api<Record<string, string>>("/api/rawtx", { chain, txids: [txid] })
      const tx = parseTxHex(hex)
      const ins = Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i))
      const prevIds = [...new Set(ins.map((x) => bytesToHex(x.txid!)).filter((t) => !/^0+$/.test(t)))]
      const prevHex: Record<string, string> = {}
      for (let i = 0; i < prevIds.length; i += 200) Object.assign(prevHex, await api<Record<string, string>>("/api/rawtx", { chain, txids: prevIds.slice(i, i + 200) }).catch(() => ({})))
      const prevTx = Object.fromEntries(Object.entries(prevHex).map(([t, h]) => [t, parseTxHex(h)]))
      const spent = ins.map((x): Spent | undefined => {
        const out = prevTx[bytesToHex(x.txid!)]?.getOutput(x.index!)
        return out?.script && out.amount !== undefined ? { amount: out.amount, script: out.script } : undefined
      })
      const all = spent.every(Boolean) ? (spent as Spent[]) : null
      const unsigned = sighashTx(tx)
      const inputs = ins.map((x, i): InputView => {
        const prevTxid = bytesToHex(x.txid!)
        const w = readP2mrWitness(x.finalScriptWitness)
        const items = x.finalScriptWitness ?? []
        const view: InputView = {
          index: i,
          prevTxid,
          vout: x.index!,
          coinbase: /^0+$/.test(prevTxid),
          sequence: x.sequence ?? 0xffffffff,
          scriptSig: x.finalScriptSig?.length ?? 0,
          witnessLen: items.length ? 1 + items.reduce((n, it) => n + itemBytes(it.length), 0) : 0,
          spent: spent[i],
          address: spent[i] && addressFor(spent[i]!.script, chain),
          w,
        }
        if (!w || w.kind === "unknown") return view
        if (!all) return { ...view, msgError: "an output it spends couldn't be read" }
        try {
          const msg = p2mrSighash(unsigned, i, all, w)
          return { ...view, msg, valid: verifyP2mrWitness(w, unsigned, i, all) }
        } catch (e) {
          return { ...view, msgError: (e as Error).message }
        }
      })
      const outputs = Array.from({ length: tx.outputsLength }, (_, o) => {
        const out = tx.getOutput(o)
        return { script: out.script!, amount: out.amount!, address: addressFor(out.script!, chain) }
      })
      return { hex, size: hex.length / 2, base: tx.toBytes(true, false).length, version: tx.version, lockTime: tx.lockTime, inputs, outputs }
    })().then(
      (data) => !off && setState({ key, data }),
      (e: Error) => !off && setState({ key, error: e.message }),
    )
    return () => {
      off = true
    }
  }, [key, chain, txid])
  return state?.key === key ? state : undefined
}

// ---------------------------------------------------------------------------------------------------------------
// Page

export function TxPage({ txid }: { txid: string }) {
  const { ready, chain, snapshots } = useWallet()
  const s = snapshots[chain]
  const state = useTx(chain, txid)
  const [picked, setPicked] = useState<number | null>(null)
  const [tab, setTab] = useState("flow")
  const back = (
    <Button asChild variant="ghost" size="sm" className="-ml-2 self-start text-muted-foreground">
      <Link href="/transactions">
        <ArrowLeftIcon /> Transactions
      </Link>
    </Button>
  )
  if (!ready || !s || !state) return <Skeleton className="h-[640px] w-full rounded-xl" />
  if (state.error || !state.data)
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {back}
        <Card className="mx-auto w-full max-w-md text-center">
          <CardHeader>
            <CardTitle>Transaction not found</CardTitle>
            <CardDescription className="break-all">
              {txid} isn&apos;t on {CHAINS[chain].label}: {state.error}
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    )
  const d = state.data
  const p2mr = d.inputs.filter((i) => i.w) as P2mrInput[]
  const selected = p2mr.find((i) => i.index === picked) ?? p2mr[0]
  const none = (
    <Card>
      <CardHeader>
        <CardTitle>No P2MR inputs</CardTitle>
        <CardDescription>None of this transaction&apos;s inputs spends a P2MR output, so it has no leaf, Merkle proof or post-quantum signature to show.</CardDescription>
      </CardHeader>
    </Card>
  )
  // which input the three "how it unlocked" tabs are about
  const picker = p2mr.length > 1 && selected && (
    <div role="radiogroup" aria-label="Input" className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted-foreground">Input</span>
      {p2mr.map((i) => (
        <button
          key={i.index}
          type="button"
          role="radio"
          aria-checked={i.index === selected.index}
          onClick={() => setPicked(i.index)}
          className={cn("rounded-full border px-2.5 py-1 font-mono transition-colors hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", i.index === selected.index && "border-primary/60 bg-primary/10")}
        >
          #{i.index} · {pathLabel(i.w)}
        </button>
      ))}
    </div>
  )
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {back}
      <Hero txid={txid} s={s} chain={chain} d={d} />
      <Tabs value={tab} onValueChange={setTab} className="gap-6">
        <TabBar
          tabs={[
            { value: "flow", label: "Flow", icon: ArrowLeftRightIcon },
            { value: "unlock", label: "Unlock path", icon: ListChecksIcon, count: p2mr.length || undefined },
            { value: "proof", label: "Merkle proof", icon: NetworkIcon },
            { value: "script", label: "Script & signature", icon: KeyRoundIcon },
            { value: "anatomy", label: "Anatomy", icon: BracesIcon },
          ]}
        >
          <TechnicalSwitch />
        </TabBar>
        <TabsContent value="flow">
          <FlowCard
            s={s}
            chain={chain}
            d={d}
            selected={selected?.index}
            onSelect={(i) => {
              setPicked(i)
              setTab("unlock")
            }}
          />
        </TabsContent>
        <TabsContent value="unlock" className="flex flex-col gap-4">
          {picker}
          {selected ? <UnlockCard key={selected.index} input={selected} /> : none}
        </TabsContent>
        <TabsContent value="proof" className="flex flex-col gap-4">
          {picker}
          {selected ? <ProofCard w={selected.w} address={selected.address} rootOk={rootOf(selected)} /> : none}
        </TabsContent>
        <TabsContent value="script" className="flex flex-col gap-4">
          {picker}
          {selected ? (
            <>
              <ScriptCard input={selected} />
              <SignatureCard w={selected.w} />
            </>
          ) : (
            none
          )}
        </TabsContent>
        <TabsContent value="anatomy">
          <AnatomyCard s={s} chain={chain} d={d} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

type P2mrInput = InputView & { w: P2mrWitness }
const rootOf = (i: P2mrInput) => (i.spent ? eq(i.w.scriptPubKey, i.spent.script) : undefined)
const sigOk = (i: InputView) => (i.valid ? Object.values(i.valid).every((x) => x !== false) : undefined)

const Stat = ({ label, children, sub }: { label: string; children: React.ReactNode; sub?: React.ReactNode }) => (
  <div>
    <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</div>
    <div className="mt-1 font-mono text-lg font-semibold tabular-nums">{children}</div>
    {sub && <div className="font-mono text-xs text-muted-foreground">{sub}</div>}
  </div>
)

function Hero({ txid, s, chain, d }: { txid: string; s: Snapshot; chain: Chain; d: Loaded }) {
  const unit = useUnit()
  const mine = s.txs.find((t) => t.txid === txid)
  const confs = mine && mine.height > 0 ? s.height - mine.height + 1 : 0
  const witness = d.size - d.base
  const weight = d.base * 4 + witness
  const vsize = Math.ceil(weight / 4)
  const inSum = d.inputs.every((i) => i.spent) ? d.inputs.reduce((n, i) => n + i.spent!.amount, 0n) : null
  const fee = inSum !== null ? Number(inSum - d.outputs.reduce((n, o) => n + o.amount, 0n)) : (mine?.fee ?? null)
  const p2mr = d.inputs.filter((i) => i.w)
  const pq = p2mr.filter((i) => KIND[i.w!.kind].pq).length
  const shrincsBytes = p2mr.reduce((n, i) => n + (i.w!.sigs.shrincs?.length ?? 0), 0)
  // weight: every non-witness byte counts 4, every witness byte 1
  const parts: Part[] = [
    { label: "non-witness ×4", size: d.base * 4, tone: "op", note: `${fmt(d.base)} B: version, inputs, outputs, lock time` },
    ...p2mr.map((i): Part => ({ label: `input #${i.index} witness`, size: witnessBytes(i.w!), tone: KIND[i.w!.kind].pq ? "sf" : "ecc", note: pathLabel(i.w!) })),
  ]
  const rest = weight - parts.reduce((n, p) => n + p.size, 0)
  if (rest > 0) parts.push({ label: "other witness", size: rest, tone: "sibling", note: "segwit marker and flag, other inputs" })
  return (
    <Card className="relative overflow-hidden">
      <div className={cn("pointer-events-none absolute -top-20 -right-20 size-64 rounded-full opacity-20 blur-3xl", CHAINS[chain].bg)} />
      <CardHeader>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <span className={cn("size-2 rounded-full", CHAINS[chain].bg)} />
          {CHAINS[chain].label}
          {!mine ? (
            <Badge variant="outline">Not in this wallet</Badge>
          ) : confs > 0 ? (
            <Badge variant="secondary">
              Block {fmt(mine.height)} · {fmt(confs)} confirmation{confs === 1 ? "" : "s"}
            </Badge>
          ) : (
            <Badge variant="secondary" className="bg-amber-500/15 text-amber-600 dark:text-amber-400">
              Mempool
            </Badge>
          )}
          {p2mr.length > 0 && (
            <Badge className={pq === p2mr.length ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300"}>
              {pq} of {d.inputs.length} input{d.inputs.length === 1 ? "" : "s"} post-quantum
            </Badge>
          )}
          {mine?.time && <span className="text-xs">{dateFmt.format(mine.time * 1000)}</span>}
        </CardDescription>
        <CardTitle className="pt-1 font-mono text-sm leading-relaxed font-medium break-all sm:text-base">{txid}</CardTitle>
        <CardAction className="flex gap-1">
          <Button variant="ghost" size="icon" aria-label="Copy transaction id" onClick={() => copy(txid, "Transaction id copied")}>
            <CopyIcon />
          </Button>
          <Button asChild variant="ghost" size="icon" aria-label="Open in explorer">
            <a href={`${s.explorer}/tx/${txid}`} target="_blank" rel="noreferrer">
              <ExternalLinkIcon />
            </a>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {mine ? (
            <Stat label="This wallet">
              <span className={mine.amount > 0 ? "text-emerald-600 dark:text-emerald-400" : mine.amount < 0 ? "text-rose-600 dark:text-rose-400" : ""}>
                {mine.amount > 0 && "+"}
                {formatAmount(mine.amount, unit)}
              </span>{" "}
              <UnitLabel chain={chain} className="text-xs" />
            </Stat>
          ) : (
            <Stat label="Outputs">{d.outputs.length}</Stat>
          )}
          <Stat label="Fee" sub={fee !== null ? `${(fee / vsize).toFixed(1)} sat/vB` : undefined}>
            {fee !== null ? fmt(fee) : "—"} <span className="text-xs font-normal text-muted-foreground">sat</span>
          </Stat>
          <Stat label="Size" sub={`${fmt(d.size)} B · ${fmt(weight)} WU`}>
            {fmt(vsize)} <span className="text-xs font-normal text-muted-foreground">vB</span>
          </Stat>
          <Stat label="Witness" sub={shrincsBytes ? `${fmt(shrincsBytes)} B of SHRINCS signatures` : undefined}>
            {Math.round((witness / d.size) * 100)}% <span className="text-xs font-normal text-muted-foreground">of bytes · {Math.round((witness / weight) * 100)}% of weight</span>
          </Stat>
        </div>
        {p2mr.length > 0 && (
          <Checks
            title={p2mr.every((i) => rootOf(i as P2mrInput) && sigOk(i)) ? "Valid, recomputed in this browser:" : "Recomputed in this browser:"}
            checks={p2mr.map((i) => ({ label: `input #${i.index} · ${pathLabel(i.w!)}`, ok: rootOf(i as P2mrInput) === false || sigOk(i) === false ? false : rootOf(i as P2mrInput) && sigOk(i) }))}
          />
        )}
        <Reveal title="What the fee pays for" hint={`${fmt(weight)} WU · ${Math.round((witness / weight) * 100)}% witness`}>
          <SizeBar parts={parts} className="h-4" />
          <Legend parts={parts} />
          <p className="text-xs text-muted-foreground">
            The bar is weight: witness bytes count a quarter of the rest, which is what keeps post-quantum signatures affordable.{" "}
            {shrincsBytes ? `${fmt(shrincsBytes)} B of SHRINCS here cost ${fmt(Math.ceil(shrincsBytes / 4))} vB.` : `A ${fmt(SL_SIGNATURE_SIZE)} B stateless SHRINCS signature costs ${fmt(Math.ceil(SL_SIGNATURE_SIZE / 4))} vB.`}
          </p>
        </Reveal>
      </CardContent>
    </Card>
  )
}

const itemBytes = (n: number) => (n < 0xfd ? 1 : 3) + n
const witnessBytes = (w: P2mrWitness) => witnessSize([...w.items, w.script, w.control].map((x) => x.length))

// ---------------------------------------------------------------------------------------------------------------
// Inputs and outputs: pick a P2MR input to see how it unlocked

function AddressCell({ s, address }: { s: Snapshot; address?: string }) {
  if (!address) return <span className="text-muted-foreground">—</span>
  const own = s.addresses.find((a) => a.address === address)
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {own ? (
        <Link href={`/addresses/${address}`} className="font-mono text-xs hover:underline">
          {shorten(address, 8)}
        </Link>
      ) : (
        <span className="font-mono text-xs">{shorten(address, 8)}</span>
      )}
      {own && <Badge variant="outline">{own.change ? "your change" : "yours"}</Badge>}
    </span>
  )
}

function FlowCard({ s, chain, d, selected, onSelect }: { s: Snapshot; chain: Chain; d: Loaded; selected?: number; onSelect: (i: number) => void }) {
  const unit = useUnit()
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Inputs</CardTitle>
          <CardDescription>Each P2MR input reveals one leaf and signs with it. Click one to follow how it unlocked.</CardDescription>
        </CardHeader>
        <CardContent className="px-0 sm:px-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4 sm:pl-2">#</TableHead>
                <TableHead>Spends</TableHead>
                <TableHead>Path</TableHead>
                <TableHead className="pr-4 text-right sm:pr-2">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.inputs.map((i) => (
                <TableRow key={i.index} data-state={i.index === selected ? "selected" : undefined} className={cn(i.w && "cursor-pointer")} onClick={() => i.w && onSelect(i.index)}>
                  <TableCell className="pl-4 font-mono text-xs text-muted-foreground sm:pl-2">{i.index}</TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <AddressCell s={s} address={i.address} />
                      {!i.coinbase && (
                        <Link href={`/transactions/${i.prevTxid}`} className="font-mono text-[11px] text-muted-foreground hover:underline" onClick={(e) => e.stopPropagation()}>
                          {shorten(i.prevTxid, 6)}:{i.vout}
                        </Link>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {i.w ? (
                      <PathBadge label={pathLabel(i.w)} pq={KIND[i.w.kind].pq} />
                    ) : (
                      <span className="text-xs text-muted-foreground">{i.coinbase ? "coinbase" : "not P2MR"}</span>
                    )}
                  </TableCell>
                  <TableCell className="pr-4 text-right font-mono text-xs tabular-nums sm:pr-2">
                    {i.spent ? (
                      <>
                        {formatAmount(Number(i.spent.amount), unit)} <UnitLabel chain={chain} />
                      </>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Outputs</CardTitle>
          <CardDescription>New P2MR outputs are 34 bytes each, whatever their leaves hold: OP_2 and a Merkle root.</CardDescription>
        </CardHeader>
        <CardContent className="px-0 sm:px-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4 sm:pl-2">#</TableHead>
                <TableHead>To</TableHead>
                <TableHead className="pr-4 text-right sm:pr-2">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.outputs.map((o, i) => (
                <TableRow key={i}>
                  <TableCell className="pl-4 font-mono text-xs text-muted-foreground sm:pl-2">{i}</TableCell>
                  <TableCell>{o.address ? <AddressCell s={s} address={o.address} /> : <span className="font-mono text-xs text-muted-foreground">{o.script[0] === 0x6a ? "OP_RETURN" : shorten(bytesToHex(o.script), 8)}</span>}</TableCell>
                  <TableCell className="pr-4 text-right font-mono text-xs tabular-nums sm:pr-2">
                    {formatAmount(Number(o.amount), unit)} <UnitLabel chain={chain} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// One input: the unlock path step by step, its Merkle proof, the leaf it revealed and the signature it carried

function UnlockCard({ input }: { input: P2mrInput }) {
  const { w } = input
  const c = KIND[w.kind]
  const rootOk = rootOf(input)
  const sigChecks: Check[] = [
    ...(w.sigs.schnorr ? [{ label: "Schnorr secp256k1", ok: input.valid?.schnorr }] : []),
    ...(w.sigs.p521 ? [{ label: w.kind === "hybrid" ? "P-521 signs m" : "P-521 Schnorr", ok: input.valid?.p521 }] : []),
    ...(w.sigs.shrincs ? [{ label: w.kind === "hybrid" ? "SHRINCS signs m ‖ e" : "SHRINCS", ok: input.valid?.shrincs }] : []),
  ]
  const allOk = rootOk && sigChecks.length > 0 && sigChecks.every((x) => x.ok)
  return (
    <Card className="relative overflow-hidden">
      <div className={cn("pointer-events-none absolute -top-20 -right-20 size-64 rounded-full opacity-15 blur-3xl", c.pq ? "bg-emerald-500" : "bg-amber-500")} />
      <CardHeader>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Input #{input.index}</Badge>
          <Badge variant="outline">{c.leaf}</Badge>
          <Badge variant="outline">{c.wallet}</Badge>
          <PathBadge label={c.pq ? "Post-quantum" : "Not post-quantum"} pq={c.pq} />
        </CardDescription>
        <CardTitle className="pt-1 text-lg">Unlock path: {pathLabel(w)}</CardTitle>
        <CardDescription>{c.note}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Checks title={allOk ? "Valid spend, recomputed here:" : "Checks, recomputed here:"} checks={[{ label: "root = spent output", ok: rootOk }, ...sigChecks]} />
        {input.msgError && <p className="text-xs text-muted-foreground">Signatures not checked: {input.msgError}.</p>}
        <Steps input={input} rootOk={rootOk} />
      </CardContent>
    </Card>
  )
}

function Steps({ input, rootOk }: { input: P2mrInput; rootOk?: boolean }) {
  const { w } = input
  const c = KIND[w.kind]
  const parts: Part[] = [
    ...sigParts(w),
    { label: "leaf script", size: w.script.length, tone: "op", note: c.title },
    { label: "control block", size: w.control.length, tone: "hash", note: `version + ${w.path.length} sibling hash${w.path.length === 1 ? "" : "es"}` },
  ]
  const hex = (b?: Uint8Array) => (b ? bytesToHex(b) : "—")
  const verifyLine = {
    secp256k1: "OP_CHECKSIG checks the BIP 340 Schnorr signature against the 32-byte key",
    hashcover: 'OP_CHECKSHRINCS pops the key and the signature: SHRINCS verify(m, sig, "bitcoin/tapscript", key)',
    double: "OP_CHECKSIGVERIFY checks the secp256k1 signature, then OP_CHECKSIG the P-521 one",
    triple: "OP_CHECKSIGVERIFY checks the secp256k1 signature, then the P-521 one, and OP_CHECKSHRINCS the SHRINCS one",
    p521tap: "OP_CHECKSIG sees a 66-byte key and checks a P-521 Schnorr signature",
    p521: "OP_CHECKSIG checks a Schnorr signature on P-521 against the 66-byte key",
    shrincs: "OP_CHECKSIG sees key type 0x01: SHRINCS verify(m, sig, empty context, key)",
    hybrid: "OP_CHECKSIG sees key type 0x03: P-521 verify(m, e), then SHRINCS verify(m ‖ e, sig, empty context, key)",
    unknown: "not checked here",
  }[w.kind]
  const siblings = `${w.path.length} sibling hash${w.path.length === 1 ? "" : "es"}`
  /** body: always shown; data: the bytes behind it, folded */
  const steps: { title: string; body: React.ReactNode; data?: React.ReactNode; ok?: boolean }[] = [
    {
      title: `The witness arrives: ${w.items.length + 2} items`,
      body: (
        <div className="flex flex-col gap-2">
          <span>
            {w.items.length > 1 ? `${w.items.length} signatures` : "A signature"}, the leaf script revealed, and a control block: {fmt(witnessBytes(w))} B in all. P2MR has no key path, so every spend ends with a script and its proof.
          </span>
          <SizeBar parts={parts} />
          <Legend parts={parts} compact />
        </div>
      ),
    },
    {
      title: "Read the control block",
      body: w.path.length ? `It names the leaf's version and carries ${siblings}: the rest of the tree, as hashes only.` : "It only names the leaf's version: there's no other leaf to prove.",
      data: (
        <span>
          First byte <Code>0x{w.control[0].toString(16)}</Code> = leaf version <Code>0x{w.version.toString(16)}</Code> with the low bit set (P2MR has no parity to carry), then {siblings} of 32 bytes.
        </span>
      ),
    },
    {
      title: "Hash the revealed leaf",
      body: "Version and script go through a tagged SHA-256: the leaf's hash.",
      data: (
        <span>
          TapLeaf(<Code>{leafPreimage(w.version, w.script)}</Code>) = <Code className="break-all">{hex(w.leafHash)}</Code>
        </span>
      ),
    },
    {
      title: "Climb to the root",
      body: !w.path.length ? "The leaf is the whole tree: its hash is the Merkle root." : `Hash it with ${w.path.length === 1 ? "the sibling" : "each sibling in turn"}, smaller hash first, up to the Merkle root.`,
      data: (
        <ol className="flex flex-col gap-1">
          {w.path.map((sib, k) => (
            <li key={k}>
              TapBranch(<Code>{shorten(hex(k ? w.branches[k - 1] : w.leafHash), 6)}</Code>, sibling <Code>{shorten(hex(sib), 6)}</Code>) = <Code className="break-all">{hex(w.branches[k])}</Code>
            </li>
          ))}
        </ol>
      ),
    },
    {
      title: "Match the coin being spent",
      ok: rootOk,
      body: `The root must be the one the coin was locked to${input.address ? ` (${shorten(input.address, 10)})` : ""}. It ${rootOk === false ? "isn't" : "is"}: this leaf was committed to when the coins were received.`,
      data: (
        <span>
          <Code>52 20 ‖ root</Code> = <Code className="break-all">{hex(w.scriptPubKey)}</Code>, the spent output&apos;s scriptPubKey.
        </span>
      ),
    },
    {
      title: "Build the message that was signed",
      body: `The TapSighash: the whole transaction, every amount and script it spends, and this leaf's hash. Change anything and the signature breaks.${w.items.length > 1 ? " Each signature has its own message, with its key type's key_version." : ""}`,
      data: (
        <span>
          BIP 341/342 script path{w.items.length > 1 ? " (the last key's message)" : ""}, key_version <Code>0x{w.keyVersion.toString(16).padStart(2, "0")}</Code>, hash type <Code>0x{w.hashType.toString(16).padStart(2, "0")}</Code>
          {w.hashType === 0 ? " (SIGHASH_DEFAULT)" : w.hashType === 1 ? " (SIGHASH_ALL)" : ""}: m = <Code className="break-all">{input.msg ? hex(input.msg) : "—"}</Code>
        </span>
      ),
    },
    { title: "Run the leaf script", ok: sigOk(input), body: `${verifyLine}.`, data: <StackRun script={w.script} version={w.version} ok={sigOk(input)} /> },
  ]
  return (
    <ol className="flex flex-col">
      {steps.map((st, i) => (
        <li key={i} className="relative flex gap-3 pb-5 last:pb-0">
          {i < steps.length - 1 && <span className="absolute top-7 bottom-0 left-3 w-px bg-border" />}
          <span
            className={cn(
              "z-10 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
              st.ok === true ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : st.ok === false ? "border-destructive bg-destructive/10 text-destructive" : "bg-card",
            )}
          >
            {i + 1}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
            <div className="text-sm font-medium">{st.title}</div>
            <div className="text-xs leading-relaxed text-muted-foreground">{st.body}</div>
            {st.data && (
              <Reveal inline title="Show the data">
                {st.data}
              </Reveal>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}

function ProofCard({ w, address, rootOk }: { w: P2mrWitness; address?: string; rootOk?: boolean }) {
  const c = KIND[w.kind]
  const revealed: MerkleLeaf = {
    hash: w.leafHash,
    title: c.title,
    pq: c.pq,
    detail: `TapLeaf · version 0x${w.version.toString(16)} · script ${w.script.length} B · ${c.alg}`,
    preimage: leafPreimage(w.version, w.script),
    status: "revealed by this spend",
  }
  const hidden: MerkleLeaf | null = w.path.length ? { hash: w.path[0], title: "Hidden leaf", status: "still hidden" } : null
  // the diagram draws the sorted order: smaller hash on the left
  const first = hidden ? w.leafHash.findIndex((x, j) => x !== hidden.hash[j]) : -1
  const leftRevealed = !hidden || (first >= 0 && w.leafHash[first] < hidden.hash[first])
  return (
    <Card>
      <CardHeader>
        <CardTitle>Merkle proof</CardTitle>
        <CardDescription>The chain only ever stored the root. This spend shows one leaf{hidden ? " and its sibling's hash: enough to rebuild that root" : ", and its hash is that root: the tree has no other leaf"}.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {w.path.length <= 1 ? (
          <MerkleDiagram root={w.root} address={address} leaves={!hidden ? [revealed] : leftRevealed ? [revealed, hidden] : [hidden, revealed]} selected={leftRevealed ? 0 : 1} />
        ) : (
          <p className="rounded-xl border bg-muted/30 p-3 text-xs text-muted-foreground">
            A tree {w.path.length} levels deep: the Unlock path tab climbs it one sibling at a time. The diagram draws two-leaf trees, which is what this wallet builds.
          </p>
        )}
        <Checks
          title="Proof check, recomputed here:"
          checks={[
            { label: "TapLeaf(version, script)", ok: true },
            ...(hidden ? [{ label: `TapBranch × ${w.path.length} = root`, ok: eq(w.branches[w.branches.length - 1], w.root) }] : []),
            { label: "root = spent output", ok: rootOk },
          ]}
        />
        <div className="flex flex-col gap-2">
          {hidden && <Explain label="What stays secret?">Everything about the other leaf: which algorithm it uses, its key, even whether it&apos;s one leaf or a whole subtree. Only its hash appears, inside the control block.</Explain>}
          <Explain label="How are these hashes made?">{LEAF_HASH_NOTE}</Explain>
        </div>
      </CardContent>
    </Card>
  )
}

function ScriptCard({ input }: { input: P2mrInput }) {
  const { w } = input
  const c = KIND[w.kind]
  return (
    <Card>
      <CardHeader>
        <CardTitle>Revealed leaf script</CardTitle>
        <CardDescription>
          {c.title} · {w.script.length} B · leaf version 0x{w.version.toString(16)}. Read it opcode by opcode, then watch it run.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ScriptView script={w.script} where="leaf" version={w.version} />
        <div className="flex flex-col gap-2">
          <div className="text-sm font-medium">The script, run on its stack</div>
          <StackRun script={w.script} version={w.version} ok={sigOk(input)} />
        </div>
        <Reveal title="Control block" hint={`${w.control.length} B · the Merkle proof`}>
          <Bytes bytes={w.control} parts={controlParts(w.control, w.version)} />
        </Reveal>
        {input.spent && (
          <Reveal title="The coin's locking script" hint="OP_2 <root>">
            <ScriptView script={input.spent.script} where="output" />
          </Reveal>
        )}
        {w.keys.shrincs && (
          <Explain label="Is it a problem that the SHRINCS key is public now?">
            No. Unlike an elliptic-curve key, a hash-based key gives a quantum computer nothing to work with: forging takes breaking the hash function itself.
          </Explain>
        )}
      </CardContent>
    </Card>
  )
}

function SignatureCard({ w }: { w: P2mrWitness }) {
  const parts = sigParts(w)
  const sh = w.sigs.shrincs
  const stateless = sh ? w.counter === null : false
  const counter = w.counter ?? 0
  return (
    <Card>
      <CardHeader>
        <CardTitle>Signature{w.items.length > 1 ? "s" : ""}</CardTitle>
        <CardDescription>
          {fmt(w.sig.length)} B{w.items.length > 1 ? ` in ${w.items.length} signatures` : ""}{sh ? (stateless ? ": SHRINCS stateless, no state needed" : `: SHRINCS stateful, one-time key #${counter}`) : ""}
          {w.kind === "hybrid" ? ", after a 132-byte P-521 signature it also covers" : ""}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {sh && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Mini label="SHRINCS" value={`${fmt(sh.length)} B`} />
            <Mini label="Kind" value={stateless ? "stateless" : `key #${counter}`} />
            <Mini label="Tree depth" value={stateless ? "—" : String(255 - sh[0])} />
            <Mini label="vs stateless" value={stateless ? "—" : `−${Math.round((1 - sh.length / SL_SIGNATURE_SIZE) * 100)}%`} />
          </div>
        )}
        <Bytes bytes={w.sig} parts={parts} fold />
        {sh && !stateless && w.counter !== undefined && (
          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium">Which one-time key signed</div>
            <div className="overflow-x-auto rounded-xl border bg-muted/20 p-3">
              <Comb state={(k) => (k === counter ? "this" : "free")} selected={counter} onSelect={() => {}} />
            </div>
            <p className="text-xs text-muted-foreground">
              Key #{counter} of {SHRINCS_STATEFUL}. Its auth path is {255 - sh[0]} hash{255 - sh[0] === 1 ? "" : "es"} of 16 B up the comb to sf_root.
            </p>
            <Explain label="Why does the key's position matter?">
              The later the key, the longer its path, so signatures grow by 16 B each time. A key is never used twice; past the last one, signatures go stateless ({fmt(SL_SIGNATURE_SIZE)} B).
            </Explain>
          </div>
        )}
        {stateless && (
          <Explain label="What is a stateless signature?">
            FORS picks hash-tree leaves from the message and a 5-layer hypertree certifies them up to sl_root. It needs no counter, so it&apos;s the fallback when the state is lost or the {SHRINCS_STATEFUL} stateful keys run out.
          </Explain>
        )}
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Anatomy: the transaction as serialized, every script as opcodes, and its raw bytes

function AnatomyCard({ s, chain, d }: { s: Snapshot; chain: Chain; d: Loaded }) {
  const own = new Map(s.addresses.map((a) => [a.address, a]))
  const tag = (address?: string) => {
    const a = address ? own.get(address) : undefined
    return a ? (a.change ? `your change #${a.index}` : `yours · receive #${a.index}`) : undefined
  }
  const inputs: AnatomyInput[] = d.inputs.map((i) => ({
    txid: i.prevTxid,
    vout: i.vout,
    sequence: i.sequence,
    scriptSig: i.scriptSig,
    amount: i.spent ? Number(i.spent.amount) : undefined,
    address: i.address,
    tag: tag(i.address),
    spk: i.spent?.script,
    witness: i.w ? { label: pathLabel(i.w), pq: KIND[i.w.kind].pq, version: i.w.version, script: i.w.script, control: i.w.control, sigParts: sigParts(i.w), valid: rootOf(i as P2mrInput) === false ? false : sigOk(i) } : undefined,
    witnessBytes: i.witnessLen,
    href: i.coinbase ? undefined : `/transactions/${i.prevTxid}`,
    coinbase: i.coinbase,
  }))
  return (
    <Card>
      <CardHeader>
        <CardTitle>Anatomy</CardTitle>
        <CardDescription>The transaction in the order its bytes are written. Open an input or an output to read its scripts as opcodes.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <TxAnatomy
          chain={chain}
          version={d.version}
          lockTime={d.lockTime}
          inputs={inputs}
          outputs={d.outputs.map((o) => ({ amount: Number(o.amount), script: o.script, address: o.address, tag: tag(o.address), href: o.address && own.has(o.address) ? `/addresses/${o.address}` : undefined }))}
          signed
        />
        <Reveal title="Raw transaction" hint={`${fmt(d.size)} B of hex`}>
          <code className="block max-h-72 overflow-y-auto rounded-lg bg-background/60 p-2 font-mono text-[11px] leading-relaxed break-all text-muted-foreground">{d.hex}</code>
          <Button variant="outline" size="sm" className="self-start" onClick={() => copy(d.hex, "Raw transaction copied")}>
            <CopyIcon /> Copy hex
          </Button>
        </Reveal>
      </CardContent>
    </Card>
  )
}
