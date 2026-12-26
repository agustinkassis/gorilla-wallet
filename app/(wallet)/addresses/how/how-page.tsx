"use client"

// "How your addresses are made": from the recovery words to one address, for the selected wallet and network. The secret
// half (words, seed, master key) is drawn with a published example, since the browser never has the wallet's; from the
// account key on, everything is the wallet's own data, recomputed here (lib/derivation).
import Link from "next/link"
import { useEffect, useMemo, useState } from "react"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DicesIcon,
  EyeIcon,
  FingerprintIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  MapPinIcon,
  NetworkIcon,
  ShieldCheckIcon,
  SproutIcon,
  TriangleAlertIcon,
  UserIcon,
  type LucideIcon,
} from "lucide-react"
import { hexToBytes } from "@noble/hashes/utils.js"
import { wordlist } from "@scure/bip39/wordlists/english.js"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { ScriptView } from "@/components/p2mr-script"
import { Bytes, Code, LEAF_HASH_NOTE, MerkleDiagram, Reveal, SCHEME_COPY, SHRINCS_KEY, TechnicalSwitch, leafPreimage, type LeafSide } from "@/components/p2mr-ui"
import { copy, shorten } from "@/components/site-header"
import { useWallet } from "@/components/wallet-provider"
import { EXAMPLE_ENTROPY, exampleSeed, pathLevels, traceAddress, xpubBytes, type AddressTrace } from "@/lib/derivation"
import { P2MR_SCHEMES, leafHash, shrincsSeedLabel, usesP521, type P2mrKeys } from "@/lib/p2mr"
import { cn } from "@/lib/utils"
import { CHAINS, CHAIN_IDS, deriveAddress, displayXpub, type Account, type Chain, type Family, type WalletInfo } from "@/lib/wallet"
import { AddressAnatomy, Bricks, ColoredAddress, DataBlock, Funnel, KeyTree, PathStairs, Regroup, Words } from "./illustrations"
import { RoundsDialog } from "./rounds-dialog"

// ---------------------------------------------------------------------------------------------------------------
// Where each thing is defined

const bip = (n: number) => `https://github.com/bitcoin/bips/blob/master/bip-${String(n).padStart(4, "0")}.mediawiki`
const REFS = {
  bip39: { name: "BIP 39", about: "Recovery words, their checksum, and the seed they turn into", href: bip(39) },
  wordlist: { name: "BIP 39 word list", about: "The 2,048 English words, in order", href: "https://github.com/bitcoin/bips/blob/master/bip-0039/english.txt" },
  vectors: { name: "BIP 39 test vectors", about: "Published examples, including the one on this page", href: "https://github.com/trezor/python-mnemonic/blob/master/vectors.json" },
  pbkdf2: { name: "RFC 8018", about: "PBKDF2, the function that stretches the words", href: "https://www.rfc-editor.org/rfc/rfc8018" },
  bip32: { name: "BIP 32", about: "Master key, chain codes and child keys", href: bip(32) },
  bip44: { name: "BIP 44", about: "The purpose / coin / account / branch / index layout", href: bip(44) },
  bip84: { name: "BIP 84", about: "Accounts for native SegWit addresses (84')", href: bip(84) },
  slip44: { name: "SLIP 44", about: "The list of coin numbers used in paths", href: "https://github.com/satoshilabs/slips/blob/master/slip-0044.md" },
  bip141: { name: "BIP 141", about: "SegWit: witness versions and pay to public key hash", href: bip(141) },
  bip173: { name: "BIP 173", about: "The bech32 address format", href: bip(173) },
  bip350: { name: "BIP 350", about: "Bech32m, for witness version 1 and up", href: bip(350) },
  bip341: { name: "BIP 341", about: "Taproot: how script trees are hashed", href: bip(341) },
  bip360: { name: "BIP 360", about: "Pay to Merkle root (P2MR), the output type used here", href: bip(360) },
  hashstone: { name: "Hashstone", about: "The upgrade SHRINCSNET runs, explained by its authors", href: "https://hashstone.org" },
  c2: { name: "Leaf version 0xc2", about: "Draft BIP: SHRINCS and P-521 keys in scripts", href: "https://github.com/bitcoin-hashstone/bips/pull/4" },
  shrincs: { name: "SHRINCS", about: "Draft BIP 363: the hash-based signature scheme", href: "https://github.com/bitcoin/bips/pull/2407" },
  source: { name: "This wallet's recipe", about: "How Gorilla Wallet derives its SHRINCS and P-521 keys", href: "https://github.com/agustinkassis/gorilla-wallet/blob/main/lib/p2mr.ts" },
} as const
type Ref = keyof typeof REFS

// ---------------------------------------------------------------------------------------------------------------
// The steps: P2MR wallets have one more, for the keys that don't come from BIP 32

type StepId = "words" | "seed" | "master" | "account" | "quantum" | "key" | "lock" | "address"
const STEPS: Record<StepId, { short: string; icon: LucideIcon; secret?: boolean }> = {
  words: { short: "Words", icon: DicesIcon, secret: true },
  seed: { short: "Seed", icon: SproutIcon, secret: true },
  master: { short: "Master key", icon: KeyRoundIcon, secret: true },
  account: { short: "Account key", icon: UserIcon },
  quantum: { short: "Extra keys", icon: ShieldCheckIcon },
  key: { short: "Address key", icon: GitBranchIcon },
  lock: { short: "Lock", icon: LockKeyholeIcon },
  address: { short: "Address", icon: MapPinIcon },
}
const stepsFor = (p2mr: boolean): StepId[] => ["words", "seed", "master", "account", ...(p2mr ? (["quantum"] as const) : []), "key", "lock", "address"]

/** Where this wallet's words are, in a sentence. */
const wordsKept = (w: WalletInfo) =>
  w.kind === "watch"
    ? "This wallet is watch-only: its words stay in the device or app that holds the keys, and Gorilla Wallet has never seen them."
    : w.kind === "env"
      ? "This wallet's words are in your server's .env file. They are never sent to this page."
      : w.needsPassword
        ? "This wallet's words are stored encrypted with its password. They are never sent to this page."
        : "This wallet's words are stored on your server without a password. They are never sent to this page."

export function HowPage() {
  const { ready, wallet, account, chain, family } = useWallet()
  if (!ready || !wallet || !account) return <Skeleton className="h-[640px] w-full rounded-xl" />
  return <Story key={`${wallet.id}:${family}`} wallet={wallet} account={account} chain={chain} family={family} />
}

function Story({ wallet, account, chain, family }: { wallet: WalletInfo; account: Account; chain: Chain; family: Family }) {
  const [change, setChange] = useState<0 | 1>(0)
  const [index, setIndex] = useState(0)
  const trace = useMemo(() => traceAddress(account, family, change, index), [account, family, change, index])
  const matches = useMemo(() => deriveAddress(account, change, index, family).address === trace.address, [account, family, change, index, trace])
  const steps = stepsFor(!!account.p2mr)
  const active = useActiveStep(steps)
  const picker = { change, index, setChange, setIndex }
  const number = (id: StepId) => steps.indexOf(id) + 1

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2 self-start text-muted-foreground">
        <Link href="/">
          <ArrowLeftIcon /> Dashboard
        </Link>
      </Button>
      <Hero wallet={wallet} account={account} chain={chain} steps={steps} trace={trace} />
      <StickyBar steps={steps} active={active} trace={trace} picker={picker} />
      <ol className="flex flex-col gap-6">
        <WordsStep n={number("words")} wallet={wallet} />
        <SeedStep n={number("seed")} wallet={wallet} p2mr={!!account.p2mr} />
        <MasterStep n={number("master")} account={account} />
        <AccountStep n={number("account")} wallet={wallet} account={account} family={family} />
        {account.p2mr && <QuantumStep n={number("quantum")} keys={account.p2mr} path={account.path} />}
        <KeyStep n={number("key")} account={account} trace={trace} picker={picker} />
        {account.p2mr ? <LeavesStep n={number("lock")} keys={account.p2mr} trace={trace} /> : <HashStep n={number("lock")} trace={trace} />}
        <AddressStep n={number("address")} chain={chain} family={family} account={account} trace={trace} matches={matches} picker={picker} />
      </ol>
      <Powers p2mr={!!account.p2mr} watchOnly={wallet.watchOnly} />
      <References p2mr={!!account.p2mr} />
    </div>
  )
}

/** The step being read: the last one whose top passed under the sticky bar */
function useActiveStep(steps: StepId[]) {
  const [active, setActive] = useState<StepId>(steps[0])
  const ids = steps.join(",")
  useEffect(() => {
    const read = () => {
      const passed = (ids.split(",") as StepId[]).filter((id) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < 240)
      setActive(passed.at(-1) ?? (ids.split(",")[0] as StepId))
    }
    read()
    window.addEventListener("scroll", read, { passive: true })
    return () => window.removeEventListener("scroll", read)
  }, [ids])
  return active
}

// ---------------------------------------------------------------------------------------------------------------
// Top: what this is, and the whole trip at a glance

function Hero({ wallet, account, chain, steps, trace }: { wallet: WalletInfo; account: Account; chain: Chain; steps: StepId[]; trace: AddressTrace }) {
  const values: Record<StepId, string> = {
    words: "12 to 24 words",
    seed: "64 bytes",
    master: account.fingerprint ? account.fingerprint.toString(16).padStart(8, "0") : "1 key",
    account: account.path,
    quantum: account.p2mr && usesP521(account.p2mr.scheme) ? "P-521 + SHRINCS" : "SHRINCS",
    key: "One per address",
    lock: account.p2mr ? "Merkle root" : "Key hash",
    address: shorten(trace.address, 5),
  }
  return (
    <Card className="relative gap-6 px-5 py-6 sm:px-7">
      <div className={cn("pointer-events-none absolute -top-24 -right-20 size-72 rounded-full opacity-20 blur-3xl", CHAINS[chain].bg)} />
      <div className="flex max-w-3xl flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline" className="gap-1.5">
            <span className={cn("size-2 rounded-full", CHAINS[chain].bg)} />
            {CHAINS[chain].label}
          </Badge>
          <Badge variant="outline">{account.p2mr ? `${P2MR_SCHEMES[account.p2mr.scheme].name} · P2MR` : "Native SegWit · P2WPKH"}</Badge>
          <Badge variant="outline">{wallet.watchOnly ? "Watch-only" : "Software wallet"}</Badge>
        </div>
        <h2 className="font-heading text-2xl leading-tight font-semibold text-balance sm:text-4xl">From a few words to every address you own</h2>
        <p className="text-sm leading-relaxed text-pretty text-muted-foreground sm:text-base">
          Your addresses aren&apos;t stored anywhere: they are calculated. The same words always give the same addresses, in the same order, which is why you back up words and not addresses. Here is each step for <span className="font-medium text-foreground">{wallet.name}</span>.
        </p>
      </div>
      <nav aria-label="The steps at a glance" className={cn("grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-4", steps.length > 7 ? "xl:grid-cols-8" : "xl:grid-cols-7")}>
        {steps.map((id, i) => {
          const { short, icon: Icon, secret } = STEPS[id]
          return (
            <a key={id} href={`#${id}`} className="group/tile relative flex flex-col gap-2 rounded-xl border bg-background/50 p-3 transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              <span className="flex items-center justify-between">
                <span className={cn("flex size-8 items-center justify-center rounded-lg", secret ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300")}>
                  <Icon className="size-4" />
                </span>
                {i < steps.length - 1 && <ArrowRightIcon className="size-3.5 text-muted-foreground" aria-hidden />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{short}</span>
                <span className="block truncate font-mono text-[11px] text-muted-foreground" title={values[id]}>
                  {values[id]}
                </span>
              </span>
            </a>
          )
        })}
      </nav>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-amber-500" /> Secret: shown with a public example
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-emerald-500" /> Public: this wallet&apos;s real data, calculated in your browser
        </span>
      </div>
    </Card>
  )
}

type Picker = { change: 0 | 1; index: number; setChange: (c: 0 | 1) => void; setIndex: (i: number) => void }

function StickyBar({ steps, active, trace, picker }: { steps: StepId[]; active: StepId; trace: AddressTrace; picker: Picker }) {
  return (
    <div className="sticky top-[4.25rem] z-[9] flex flex-col gap-2 rounded-xl border bg-background p-2 shadow-glass lg:flex-row lg:items-center lg:justify-between">
      <nav aria-label="Steps" className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none]">
        {steps.map((id, i) => (
          <a
            key={id}
            href={`#${id}`}
            aria-current={id === active ? "step" : undefined}
            title={STEPS[id].short}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              id === active && "bg-foreground/10 text-foreground",
            )}
          >
            <span className="font-mono">{i + 1}</span>
            <span className={cn(id !== active && "hidden xl:inline")}>{STEPS[id].short}</span>
          </a>
        ))}
      </nav>
      <div className="flex shrink-0 items-center gap-2 text-xs">
        <IndexButtons {...picker} />
        <ColoredAddress parts={{ ...trace.parts, program: `${trace.parts.program.slice(0, 5)}…${trace.parts.program.slice(-3)}` }} />
      </div>
    </div>
  )
}

function IndexButtons({ change, index, setIndex }: Picker) {
  return (
    <span className="flex items-center gap-0.5">
      <Button variant="ghost" size="icon-xs" aria-label="Previous address" disabled={index === 0} onClick={() => setIndex(index - 1)}>
        <ChevronLeftIcon />
      </Button>
      <span className="min-w-20 text-center font-medium tabular-nums">
        {change ? "Change" : "Receive"} #{index}
      </span>
      <Button variant="ghost" size="icon-xs" aria-label="Next address" disabled={index >= 999} onClick={() => setIndex(index + 1)}>
        <ChevronRightIcon />
      </Button>
    </span>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// A step: the explanation on the left, its drawing on the right

function Step({ id, n, title, own, refs, text, math, children, wide }: { id: StepId; n: number; title: string; own?: boolean; refs: Ref[]; text: React.ReactNode; math?: React.ReactNode; children: React.ReactNode; wide?: React.ReactNode }) {
  return (
    <li id={id} className="scroll-mt-44 lg:scroll-mt-36">
      <Card className="gap-6 px-5 py-6 sm:px-7">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-10">
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-full bg-foreground font-mono text-xs font-semibold text-background">{n}</span>
              {own ? (
                <Badge variant="outline" className="gap-1 border-emerald-500/40 text-emerald-700 dark:text-emerald-300">
                  <EyeIcon /> Your wallet&apos;s data
                </Badge>
              ) : (
                <Badge variant="outline" className="gap-1 border-amber-500/40 text-amber-700 dark:text-amber-300">
                  <FlaskConicalIcon /> Public example
                </Badge>
              )}
            </div>
            <h3 className="font-heading text-xl font-semibold text-balance">{title}</h3>
            <div className="flex max-w-prose flex-col gap-3 text-sm leading-relaxed text-pretty text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground">{text}</div>
            {math && (
              <Reveal inline title="The exact calculation">
                {math}
              </Reveal>
            )}
            <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-xs text-muted-foreground">Defined in</span>
              {refs.map((r) => (
                <a key={r} href={REFS[r].href} target="_blank" rel="noreferrer" title={REFS[r].about} className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium transition-colors hover:border-foreground/40 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                  <BookOpenIcon className="size-3" /> {REFS[r].name}
                </a>
              ))}
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-1 lg:pt-11">{children}</div>
        </div>
        {wide}
      </Card>
    </li>
  )
}

const Note = ({ icon: Icon = TriangleAlertIcon, children }: { icon?: LucideIcon; children: React.ReactNode }) => (
  <div className="flex gap-2.5 rounded-xl border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-foreground">
    <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    <span>{children}</span>
  </div>
)

const Formula = ({ children }: { children: React.ReactNode }) => <code className="block rounded-lg bg-muted px-3 py-2 font-mono text-[11px] leading-relaxed break-words text-foreground">{children}</code>

// one PBKDF2 of 2048 rounds, the first time the page opens
let cached: ReturnType<typeof exampleSeed> | undefined
const example = () => (cached ??= exampleSeed(wordlist))

function WordsStep({ n, wallet }: { n: number; wallet: WalletInfo }) {
  const [picked, setPicked] = useState(0)
  const { words, checksumBits } = example()
  return (
    <Step
      id="words"
      n={n}
      title="Your words are a big random number"
      refs={["bip39", "wordlist", "vectors"]}
      text={
        <>
          <p>
            Everything starts with a random number. People copy long numbers badly, so it&apos;s written as <strong>12 to 24 words</strong> from a fixed list of 2,048. Each word stands for 11 bits of the number.
          </p>
          <p>The end of the last word is a checksum: it&apos;s how a wallet notices most typing mistakes.</p>
          <Note icon={LockKeyholeIcon}>{wordsKept(wallet)} The words you see here are a published example. Never send coins to them.</Note>
        </>
      }
      math={
        <>
          <Formula>checksum = first {checksumBits} bits of SHA256(random number)</Formula>
          <p>
            {words.length} words × 11 bits = {words.length * 11} bits: {words.length * 11 - checksumBits} random and {checksumBits} of checksum. With 24 words it&apos;s 256 and 8.
          </p>
        </>
      }
    >
      <Words words={words} entropy={EXAMPLE_ENTROPY} checksumBits={checksumBits} picked={picked} onPick={setPicked} />
    </Step>
  )
}

function SeedStep({ n, wallet, p2mr }: { n: number; wallet: WalletInfo; p2mr: boolean }) {
  const { words, seed } = example()
  return (
    <Step
      id="seed"
      n={n}
      title="The words are stretched into a seed"
      refs={["bip39", "pbkdf2"]}
      text={
        <>
          <p>
            The words go through the same scrambling function <strong>2,048 times</strong>. Out comes the seed: 64 bytes that look random but are always the same for the same words. Repeating it makes guessing words slower.
          </p>
          <p>
            An optional passphrase is mixed in here. A different passphrase gives a different seed, so a completely different wallet.{" "}
            {wallet.watchOnly ? "This page can't tell whether yours uses one." : wallet.passphrase ? <strong>This wallet uses one: you need it as well as the words to restore it.</strong> : <strong>This wallet has none.</strong>}
          </p>
          {p2mr && <p>Remember this point: your SHRINCSNET wallet takes more than one kind of key straight from the seed.</p>}
        </>
      }
      math={<Formula>seed = PBKDF2(HMAC-SHA512, password = words, salt = &quot;mnemonic&quot; + passphrase, 2048 rounds, 64 bytes)</Formula>}
    >
      <div className="rounded-xl border bg-background/50 p-3 text-center font-mono text-xs leading-relaxed">
        {words
          .slice(0, 4)
          .map((w) => w.word)
          .join(" ")}{" "}
        … {words.at(-1)!.word}
      </div>
      <Dialog>
        <Funnel opens>PBKDF2 · 2,048 rounds</Funnel>
        <RoundsDialog mnemonic={words.map((w) => w.word).join(" ")} />
      </Dialog>
      <DataBlock label="Seed of the example" bytes={seed} tone="seed" />
    </Step>
  )
}

function MasterStep({ n, account }: { n: number; account: Account }) {
  const { key, chainCode, fingerprint } = example()
  const hex = (f: number) => f.toString(16).padStart(8, "0")
  return (
    <Step
      id="master"
      n={n}
      title="The seed becomes one master key"
      refs={["bip32"]}
      text={
        <>
          <p>
            One more hash turns the seed into 64 bytes, cut in half. The first half is the <strong>master private key</strong>. The second is the <strong>chain code</strong>, extra data that child keys need.
          </p>
          <p>From this single key grows a tree with room for billions of keys. That&apos;s why you back up the words once, not every address.</p>
          <p>
            A master key also has a short public name, its <strong>fingerprint</strong>. Signing devices use it to recognise their own keys.
          </p>
          <Note icon={FingerprintIcon}>
            {account.fingerprint ? (
              <>
                This wallet&apos;s fingerprint is <Code>{hex(account.fingerprint)}</Code>. The example&apos;s is <Code>{hex(fingerprint)}</Code>.
              </>
            ) : (
              "This wallet's fingerprint isn't known: it was imported without one."
            )}
          </Note>
        </>
      }
      math={
        <>
          <Formula>I = HMAC-SHA512(key = &quot;Bitcoin seed&quot;, data = seed)</Formula>
          <Formula>private key = I[0…31], chain code = I[32…63]</Formula>
          <Formula>fingerprint = first 4 bytes of RIPEMD160(SHA256(public key))</Formula>
        </>
      }
    >
      <Funnel>HMAC-SHA512</Funnel>
      <div className="grid gap-2 sm:grid-cols-2">
        <DataBlock label="Private key" bytes={key} tone="ecc" columns={8} note="Can spend everything. Never leaves the signer." />
        <DataBlock label="Chain code" bytes={chainCode} tone="sibling" columns={8} note="Can't spend. Helps calculate child keys." />
      </div>
    </Step>
  )
}

function AccountStep({ n, wallet, account, family }: { n: number; wallet: WalletInfo; account: Account; family: Family }) {
  const levels = pathLevels(account.path)
  const xpub = displayXpub(account.xpub, family)
  const prefix = xpub.slice(0, 4)
  const bytes = useMemo(() => xpubBytes(account.xpub, family), [account.xpub, family])
  return (
    <Step
      id="account"
      n={n}
      own
      title="A path leads to your account key"
      refs={["bip32", "bip44", "bip84", "slip44"]}
      text={
        <>
          <p>
            Each number in <Code>{account.path}</Code> is one step down the tree. Wallets agree on what the levels mean, so another app can find the same account from your words.
          </p>
          {account.p2mr && <p>The 84 is kept from SegWit accounts, but here the path leads to P2MR addresses.</p>}
          <p>
            The <strong>&apos;</strong> marks a hardened step (closed padlock): it can only be taken with the private key, so nobody can climb from this account to your others.
          </p>
          <p>
            Here the public half is copied out: the <strong>extended public key</strong>, or {prefix}. {wallet.watchOnly ? "It's the only thing this watch-only wallet has." : "It's what this page works with."} {account.p2mr ? "It can calculate the secp256k1 half of every address" : "It can calculate every address in the account"}, but it can&apos;t spend.
          </p>
          <Note>Treat your {prefix} as private: {account.p2mr ? "it ties all your spends together." : "whoever has it can see all your addresses and balances."}</Note>
          {wallet.mainKeyOnTestnets && <p>This wallet was imported with a Bitcoin key, and its testnet addresses reuse that same key. That&apos;s why the path has Bitcoin&apos;s coin number.</p>}
          {wallet.watchOnly && !account.fingerprint && <p>The path is the usual one, assumed: an extended key imported on its own doesn&apos;t say where it came from.</p>}
        </>
      }
      math={
        <>
          <Formula>hardened child: I = HMAC-SHA512(chain code, 0x00 ‖ parent private key ‖ number + 2³¹)</Formula>
          <Formula>child private key = I[0…31] + parent private key, child chain code = I[32…63]</Formula>
        </>
      }
      wide={
        <div className="flex flex-col gap-3 rounded-xl border bg-background/50 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">What&apos;s inside your {prefix}</span>
            <Button variant="ghost" size="xs" onClick={() => copy(xpub, `${prefix} copied`)}>
              <CopyIcon /> Copy
            </Button>
          </div>
          <code className="font-mono text-xs leading-relaxed break-all text-muted-foreground">{xpub}</code>
          <Bytes
            bytes={bytes}
            parts={[
              { label: "Version", size: 4, tone: "type", note: `makes it start with "${prefix}"` },
              { label: "Depth", size: 1, tone: "op", note: `${bytes[4]} steps below the master key` },
              { label: "Parent", size: 4, tone: "sibling", note: "fingerprint of the key above" },
              { label: "Number", size: 4, tone: "sl", note: "the last step of the path" },
              { label: "Chain code", size: 32, tone: "hash", note: "needed to calculate child keys" },
              { label: "Public key", size: 33, tone: "ecc", note: "your account's secp256k1 key" },
            ]}
          />
        </div>
      }
    >
      <PathStairs levels={levels} />
    </Step>
  )
}

function QuantumStep({ n, keys, path }: { n: number; keys: P2mrKeys; path: string }) {
  const p521 = keys.p521 ? hexToBytes(keys.p521) : undefined
  const shrincs = hexToBytes(keys.shrincs)
  return (
    <Step
      id="quantum"
      n={n}
      own
      title={p521 ? "Two more keys, on their own branches" : "One more key, on its own branch"}
      refs={["shrincs", ...(p521 ? (["c2"] as const) : []), "hashstone", "source"]}
      text={
        <>
          <p>
            Bitcoin&apos;s keys use the secp256k1 curve, which a large enough quantum computer could break. <strong>{P2MR_SCHEMES[keys.scheme].name}</strong> wallets add {p521 ? "a P-521 key, on a different curve, and a SHRINCS key" : "a SHRINCS key"}
            , which is built only from hashes.
          </p>
          <p>
            {p521 ? "They come" : "It comes"} straight from the seed, not from the master key. So even someone who broke your secp256k1 keys would learn nothing about {p521 ? "these" : "this one"}.
          </p>
          <Note>
            There&apos;s no standard for this step yet: it&apos;s Gorilla Wallet&apos;s own recipe. Other wallets won&apos;t find these addresses from your words. The kind you chose is part of the recipe too: restoring needs the same one.
          </Note>
        </>
      }
      math={
        <>
          <Formula>
            SHRINCS secret = HMAC-SHA512(seed, &quot;Gorilla/{shrincsSeedLabel(keys.scheme)} {path}&quot;)[0…47]
          </Formula>
          {p521 && <Formula>P-521 secret = HMAC-SHA512(seed, &quot;Gorilla/P-521 account {path}&quot;), widened and reduced to the curve&apos;s order</Formula>}
        </>
      }
      wide={
        <div className="flex flex-col gap-3 rounded-xl border bg-background/50 p-4">
          <span className="text-sm font-medium">Your SHRINCS public key</span>
          <Bytes bytes={shrincs} parts={SHRINCS_KEY} />
          {p521 && (
            <>
              <span className="border-t pt-3 text-sm font-medium">Your P-521 account key</span>
              <Bytes
                bytes={p521}
                parts={[
                  { label: "Sign", size: 1, tone: "type", note: "which of the two points with this x" },
                  { label: "x coordinate", size: 66, tone: "ecc", note: "each address gets its own child of this key" },
                ]}
              />
            </>
          )}
        </div>
      }
    >
      <SeedFork p521={!!p521} />
    </Step>
  )
}

/** The seed and the branches that leave it, each ending in its brick */
function SeedFork({ p521 }: { p521: boolean }) {
  const lanes = [
    { alg: "secp256k1" as const, via: "Master key, then the path", stroke: "stroke-amber-500" },
    ...(p521 ? [{ alg: "p521" as const, via: "Its own hash", stroke: "stroke-sky-500" }] : []),
    { alg: "shrincs" as const, via: "Its own hash", stroke: "stroke-fuchsia-500" },
  ]
  return (
    <div className="flex flex-col items-stretch">
      <span className="self-center rounded-xl border border-violet-500/40 bg-violet-500/10 px-5 py-2 text-sm font-medium">Seed</span>
      <svg viewBox="0 0 300 48" preserveAspectRatio="none" className="h-12 w-full" aria-hidden>
        {lanes.map((l, i) => {
          const x = (300 / lanes.length) * (i + 0.5)
          return <path key={l.alg} d={`M150 0 C150 30, ${x} 18, ${x} 48`} strokeWidth={2} vectorEffect="non-scaling-stroke" className={cn("fill-none", l.stroke)} />
        })}
      </svg>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${lanes.length}, minmax(0, 1fr))` }}>
        {lanes.map((l) => (
          <div key={l.alg} className="flex flex-col items-center gap-2 rounded-xl border bg-background/50 px-2 py-3 text-center">
            <Bricks algs={[l.alg]} className="w-full max-w-32" />
            <span className="text-xs text-muted-foreground">{l.via}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function KeyStep({ n, account, trace, picker }: { n: number; account: Account; trace: AddressTrace; picker: Picker }) {
  const { change, index, setChange, setIndex } = picker
  const p2mr = account.p2mr
  return (
    <Step
      id="key"
      n={n}
      own
      title="Every address gets its own key"
      refs={["bip32", "bip44", ...(p2mr && usesP521(p2mr.scheme) ? (["source"] as const) : [])]}
      text={
        <>
          <p>
            Two last steps, both simple counters. The first picks a branch: <strong>0 to receive</strong> payments, <strong>1 for change</strong>, what&apos;s left over when you pay. The second counts up: 0, 1, 2…
          </p>
          <p>These steps aren&apos;t hardened, so the public account key is enough to take them. That&apos;s how the wallet can show new addresses without touching your words.</p>
          <p>
            A new key per address also keeps your payments harder to link. <strong>Pick any key in the tree below</strong>: the rest of this page follows it.
          </p>
          {p2mr && (
            <p>
              {usesP521(p2mr.scheme) ? "The P-521 key follows the same counters. " : ""}The SHRINCS key doesn&apos;t change: it&apos;s one per wallet, so its signature counter is never split.
            </p>
          )}
        </>
      }
      math={
        <>
          <Formula>I = HMAC-SHA512(chain code, parent public key ‖ number)</Formula>
          <Formula>child public key = parent public key + I[0…31] · G</Formula>
          <p>The private keys follow the same sum. So never give anyone a single address&apos;s private key: together with the extended public key, it gives away the whole account.</p>
          {p2mr && usesP521(p2mr.scheme) && <p>P-521 child keys use the same idea on their curve, with this wallet&apos;s own hash labels.</p>}
        </>
      }
      wide={<KeyTree change={change} index={index} onChange={setChange} onIndex={setIndex} />}
    >
      <div className="flex items-center justify-between gap-2 py-1">
        <code className="font-mono text-xs text-muted-foreground">
          {account.path}/<span className="font-semibold text-foreground">{change}</span>/<span className="font-semibold text-foreground">{index}</span>
        </code>
        <IndexButtons {...picker} />
      </div>
      <DataBlock label={p2mr ? "This address's secp256k1 key" : "This address's public key"} bytes={trace.ecc?.secp256k1 ?? trace.publicKey} tone="ecc" columns={p2mr ? 16 : 11} />
      {trace.ecc?.p521 && (
        <div className="pt-1">
          <DataBlock label="This address's P-521 key" bytes={trace.ecc.p521} tone="type" columns={22} />
        </div>
      )}
    </Step>
  )
}

function HashStep({ n, trace }: { n: number; trace: AddressTrace }) {
  return (
    <Step
      id="lock"
      n={n}
      own
      title="The key is hashed into a lock"
      refs={["bip141", "bip84"]}
      text={
        <>
          <p>
            The address doesn&apos;t contain your public key, only a <strong>20-byte fingerprint of it</strong>, made with two hash functions in a row. Hashes only go one way: from the result nobody can get the key back.
          </p>
          <p>
            Paying you means locking coins to that hash. To spend them, your wallet shows the public key and a signature, and the network checks that the key hashes to the same 20 bytes.
          </p>
          <p>So the key stays hidden until the first time you spend from the address.</p>
        </>
      }
      math={<Formula>key hash = RIPEMD160(SHA256(public key))</Formula>}
      wide={
        <Reveal title="The lock as the network stores it" hint={`${trace.script.length} bytes`}>
          <ScriptView script={trace.script} where="output" />
        </Reveal>
      }
    >
      <DataBlock label="Public key" bytes={trace.publicKey} tone="ecc" columns={11} hex={false} />
      <Funnel>SHA-256</Funnel>
      <DataBlock label="First hash" bytes={trace.sha} tone="sibling" hex={false} />
      <Funnel>RIPEMD-160</Funnel>
      <DataBlock label="Key hash: your lock" bytes={trace.program} tone="hash" columns={10} />
    </Step>
  )
}

function LeavesStep({ n, keys, trace }: { n: number; keys: P2mrKeys; trace: AddressTrace }) {
  const tree = trace.tree!
  const sides: LeafSide[] = tree.ecc ? ["ecc", "pqc"] : ["pqc"]
  const [picked, setPicked] = useState<0 | 1>(0)
  const leaf = (side: LeafSide) => {
    const { version, script } = tree[side]!
    const c = SCHEME_COPY[keys.scheme][side]!
    return { hash: leafHash(tree[side]!), title: c.title, pq: c.pq, detail: `script of ${script.length} bytes · ${c.alg}`, preimage: leafPreimage(version, script), status: side === "ecc" ? "everyday" : tree.ecc ? "in reserve" : "every payment" }
  }
  const shown = tree[sides[picked]]!
  return (
    <Step
      id="lock"
      n={n}
      own
      title={tree.ecc ? "The keys become two ways to spend, hashed into one" : "The keys become one way to spend, then a hash"}
      refs={["bip360", "bip341", "c2", "hashstone"]}
      text={
        <>
          <p>
            Your keys are written into {tree.ecc ? "small scripts called leaves. Each leaf is one way to spend, and it needs a signature from every key it holds" : "one small script, called a leaf. Spending needs a signature from all three keys"}.
          </p>
          <p>
            {tree.ecc
              ? "Each leaf is hashed, and the two hashes are hashed together. The 32-byte result, the Merkle root, is your lock: it commits to both ways without showing either."
              : "The leaf is hashed, and with a single leaf that hash is already the Merkle root: your 32-byte lock."}
          </p>
          <p>{tree.ecc ? "Spending reveals only the leaf you use. The other one stays hidden behind its hash." : "Nobody sees your keys until you spend, and seeing them isn't enough to take the coins."}</p>
        </>
      }
      math={<p>{LEAF_HASH_NOTE}</p>}
      wide={
        <div className="flex flex-col gap-3">
          <MerkleDiagram root={trace.program} address={trace.address} leaves={tree.ecc ? [leaf("ecc"), leaf("pqc")] : [leaf("pqc")]} selected={picked} onSelect={tree.ecc && setPicked} />
          <Reveal title={tree.ecc ? `The ${picked ? "reserve" : "everyday"} leaf's script` : "The leaf's script"} hint={`${shown.script.length} bytes`}>
            <ScriptView script={shown.script} where="leaf" version={shown.version} />
          </Reveal>
        </div>
      }
    >
      <div className={cn("grid items-end gap-3", tree.ecc && "grid-cols-2")}>
        {sides.map((side) => (
          <div key={side} className="flex h-full flex-col items-center justify-end gap-3 rounded-xl border bg-background/50 px-3 py-4 text-center">
            <Bricks algs={tree[side]!.algs} className="w-full max-w-40" />
            <span className="text-xs">
              <span className="block font-medium">{side === "ecc" ? "Everyday" : tree.ecc ? "In reserve" : "Every payment"}</span>
              <span className="text-muted-foreground">{tree[side]!.algs.length === 1 ? "one signature" : `${tree[side]!.algs.length === 2 ? "two" : "three"} signatures`}</span>
            </span>
          </div>
        ))}
      </div>
      <Funnel>{tree.ecc ? "TapLeaf, then TapBranch" : "TapLeaf"}</Funnel>
      <DataBlock label="Merkle root: your lock" bytes={trace.program} tone="hash" />
    </Step>
  )
}

/** What the network prefix says, and which of the app's networks share it */
function prefixNote(family: Family) {
  if (family === "main") {
    const names = CHAIN_IDS.filter((c) => CHAINS[c].family === "main").map((c) => CHAINS[c].label)
    return `The main network. ${names.slice(0, -1).join(", ")} and ${names.at(-1)} all use it, so the same address exists on each: always check which network a payment is on.`
  }
  if (family === "regtest") return "A private test network on your own machine. These coins have no value."
  if (family === "shrincs") return "A test network. SHRINCSNET shares this prefix with Bitcoin's testnets, but only SHRINCSNET protects this kind of address. These coins have no value."
  return "A test network. Testnet3, Testnet4 and Signet share it, so the same address works on all of them. These coins have no value."
}

function AddressStep({ n, chain, family, account, trace, matches, picker }: { n: number; chain: Chain; family: Family; account: Account; trace: AddressTrace; matches: boolean; picker: Picker }) {
  const format = trace.version ? "bech32m" : "bech32"
  return (
    <Step
      id="address"
      n={n}
      own
      title="The lock is written as text you can share"
      refs={trace.version ? ["bip350", "bip173", "bip360"] : ["bip173", "bip141"]}
      text={
        <>
          <p>
            Last step: your {trace.program.length}-byte lock is written with 32 letters and numbers that are hard to confuse. There&apos;s no 1, b, i or o in it. The format is called <strong>{format}</strong>.
          </p>
          <p>In front go the network and the lock&apos;s version. At the end goes a checksum: if someone mistypes a letter, wallets refuse the address instead of losing the coins.</p>
          <p>No secret is needed for this step, and nothing is registered anywhere. The address exists because the numbers do.</p>
        </>
      }
      math={<p>Each letter carries 5 bits, so the bytes are cut again in groups of 5. Below, the first five bytes of your lock become the first eight letters.</p>}
      wide={
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 rounded-xl border bg-background/50 p-4">
            <span className="text-sm font-medium">From bytes to letters: the start of your lock</span>
            <Regroup program={trace.program} />
          </div>
          <div className="flex flex-col gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="flex items-start gap-2 text-sm">
              {matches ? <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" /> : <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />}
              <span>
                {matches ? "It matches: " : "It doesn't match: "}
                <span className="text-muted-foreground">
                  {matches ? "calculated step by step on this page, it's the same address your wallet shows as" : "this page got a different address from the one your wallet shows as"} {picker.change ? "change" : "receive"} #{picker.index} on {CHAINS[chain].label}.
                </span>
              </span>
            </span>
            <span className="flex shrink-0 gap-2">
              <Button variant="outline" size="sm" onClick={() => copy(trace.address, "Address copied")}>
                <CopyIcon /> Copy
              </Button>
              {account.p2mr && picker.index < 10 && (
                <Button asChild variant="outline" size="sm">
                  <Link href={`/addresses/${trace.address}`}>
                    <NetworkIcon /> Open address
                  </Link>
                </Button>
              )}
            </span>
          </div>
        </div>
      }
    >
      <AddressAnatomy
        trace={trace}
        notes={{
          hrp: prefixNote(family),
          separator: "Always a 1. It marks where the prefix ends.",
          version: trace.version ? "z means version 2: pay to a Merkle root (P2MR)." : "q means version 0: native SegWit.",
          program: trace.version ? "The 32 bytes of the Merkle root, in 52 letters." : "The 20 bytes of the key hash, in 32 letters.",
          checksum: "Six letters calculated from everything before them.",
        }}
      />
    </Step>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Closing: what each piece gives away, and where to read more

function Powers({ p2mr, watchOnly }: { p2mr: boolean; watchOnly: boolean }) {
  const rows = [
    { icon: MapPinIcon, name: "An address", see: "Its own payments", spend: "No", share: "Yes, to get paid", tone: "text-emerald-600 dark:text-emerald-400" },
    { icon: UserIcon, name: "The extended public key", see: p2mr ? "Your secp256k1 public keys" : "Every address and balance", spend: "No", share: "Only with apps you trust to see your balance", tone: "text-amber-600 dark:text-amber-400" },
    { icon: DicesIcon, name: "The words", see: "Everything", spend: "Yes, all of it", share: "Never", tone: "text-rose-600 dark:text-rose-400" },
  ]
  return (
    <Card className="gap-4 px-5 py-6 sm:px-7">
      <div className="flex flex-col gap-1">
        <h3 className="font-heading text-xl font-semibold">What each piece lets someone do</h3>
        <p className="text-sm text-muted-foreground">The calculation only runs forwards, so each piece reveals what comes after it and nothing before.{watchOnly ? " This wallet holds only the middle one." : ""}</p>
      </div>
      <ul className="grid gap-3 md:grid-cols-3">
        {rows.map((r) => (
          <li key={r.name} className="flex flex-col gap-3 rounded-xl border bg-background/50 p-4">
            <span className="flex items-center gap-2 text-sm font-medium">
              <r.icon className={cn("size-4", r.tone)} /> {r.name}
            </span>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-muted-foreground">Shows</dt>
              <dd>{r.see}</dd>
              <dt className="text-muted-foreground">Can spend</dt>
              <dd>{r.spend}</dd>
              <dt className="text-muted-foreground">Share it?</dt>
              <dd className={cn("font-medium", r.tone)}>{r.share}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function References({ p2mr }: { p2mr: boolean }) {
  const list: Ref[] = ["bip39", "wordlist", "pbkdf2", "bip32", "bip44", "bip84", "slip44", "bip141", "bip173", ...(p2mr ? (["bip350", "bip341", "bip360", "c2", "shrincs", "hashstone", "source"] as const) : [])]
  return (
    <Card className="gap-4 px-5 py-6 sm:px-7">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h3 className="font-heading text-xl font-semibold">Read the definitions</h3>
          <p className="text-sm text-muted-foreground">Every step follows a public document. BIPs are Bitcoin Improvement Proposals{p2mr ? "; some of the SHRINCSNET ones are still drafts" : ""}.</p>
        </div>
        <TechnicalSwitch />
      </div>
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {list.map((r) => (
          <li key={r}>
            <a href={REFS[r].href} target="_blank" rel="noreferrer" className="flex h-full flex-col gap-0.5 rounded-xl border bg-background/50 px-3 py-2.5 transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              <span className="text-sm font-medium">{REFS[r].name}</span>
              <span className="text-xs text-muted-foreground">{REFS[r].about}</span>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  )
}
