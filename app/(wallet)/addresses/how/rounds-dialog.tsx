"use client"
// Inside "PBKDF2 · 2,048 rounds": every round of the published example, one by one, until the mix is the seed.

import { useEffect, useMemo, useState } from "react"
import { ArrowRightIcon, CheckCircle2Icon, ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, RotateCcwIcon, SkipForwardIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { SEED_ROUNDS, seedRounds } from "@/lib/derivation"
import { DataBlock } from "./illustrations"

const hex = (b: number) => b.toString(16).padStart(2, "0")
const bin = (b: number) => b.toString(2).padStart(8, "0")

/** Goes inside a Dialog */
export function RoundsDialog({ mnemonic }: { mnemonic: string }) {
  return (
    <DialogContent className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto p-5 sm:max-w-4xl sm:p-7">
      <div className="flex flex-col gap-2 pr-8">
        <DialogTitle className="text-xl leading-tight font-semibold">From the words to the seed, round by round</DialogTitle>
        <DialogDescription>Each round scrambles the previous round&apos;s output, using the words as the key. Every output is mixed into one result, and after round 2,048 that result is the seed.</DialogDescription>
      </div>
      <Rounds mnemonic={mnemonic} />
    </DialogContent>
  )
}

function Rounds({ mnemonic }: { mnemonic: string }) {
  const { salt, rounds } = useMemo(() => seedRounds(mnemonic), [mnemonic])
  const [n, setN] = useState(1)
  const [playing, setPlaying] = useState(false)
  const last = n === SEED_ROUNDS
  const running = playing && !last

  // the first rounds slowly enough to follow, then faster and faster
  useEffect(() => {
    if (!running) return
    const t = setTimeout(() => setN(Math.min(SEED_ROUNDS, n + Math.ceil(n / 20))), n < 8 ? 700 : 60)
    return () => clearTimeout(t)
  }, [running, n])

  const go = (to: number) => {
    setPlaying(false)
    setN(Math.min(SEED_ROUNDS, Math.max(1, to)))
  }
  const { output, mix } = rounds[n - 1]
  const previous = rounds[n - 2]
  const words = mnemonic.split(" ")

  return (
    <>
      <div className="sticky -top-5 z-10 flex flex-col gap-3 rounded-xl border bg-popover sm:-top-7 p-3 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm font-medium">
            Round <span className="font-mono text-lg font-semibold tabular-nums">{n.toLocaleString("en-US")}</span> <span className="text-muted-foreground">of {SEED_ROUNDS.toLocaleString("en-US")}</span>
          </p>
          <Button variant="outline" size="icon-sm" aria-label="Previous round" disabled={n === 1} onClick={() => go(n - 1)}>
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next round" disabled={last} onClick={() => go(n + 1)}>
            <ChevronRightIcon />
          </Button>
          <Button
            size="sm"
            className="w-24"
            onClick={() => {
              if (last) setN(1)
              setPlaying(!running)
            }}
          >
            {running ? <PauseIcon /> : last ? <RotateCcwIcon /> : <PlayIcon />}
            {running ? "Pause" : last ? "Replay" : "Play"}
          </Button>
          <Button variant="outline" size="sm" disabled={last} onClick={() => go(SEED_ROUNDS)}>
            <SkipForwardIcon /> Last round
          </Button>
        </div>
        <input type="range" min={1} max={SEED_ROUNDS} value={n} onChange={(e) => go(e.target.valueAsNumber)} aria-label="Round" className="w-full cursor-pointer accent-foreground" />
      </div>

      <div className="grid gap-x-3 gap-y-2 md:grid-cols-3">
        <Stage n={1} title="Goes in">
          <DataBlock
            label={previous ? `Output of round ${(n - 1).toLocaleString("en-US")}` : "Salt"}
            bytes={previous ? previous.output : salt}
            tone="sibling"
            note={previous ? undefined : 'The text "mnemonic" and the number 1. A passphrase would go between them; the example has none.'}
          />
        </Stage>
        <Stage n={2} title="Scramble with the words">
          <DataBlock label={`Output of round ${n.toLocaleString("en-US")}`} bytes={output} tone="hash" />
        </Stage>
        <Stage n={3} title="Mix into the result">
          <DataBlock label={last ? "The seed" : "Result so far"} bytes={mix} tone="seed" />
        </Stage>
      </div>

      <div className="grid gap-3 text-xs leading-relaxed md:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-xl border bg-background/50 p-3">
          <p className="font-medium">Scramble: HMAC-SHA512</p>
          <code className="font-mono text-[11px] break-words text-muted-foreground">
            HMAC-SHA512(key = &quot;{words.slice(0, 2).join(" ")} … {words.at(-1)}&quot;, data = {previous ? `output of round ${n - 1}` : "salt"})
          </code>
          <p className="text-muted-foreground">Changing one letter of the words changes every round. Each round needs the one before it, so nobody can skip ahead.</p>
        </div>
        <div className="flex flex-col gap-2 rounded-xl border bg-background/50 p-3">
          <p className="font-medium">Mix: XOR, shown on the first byte</p>
          {previous ? (
            <dl className="grid w-fit grid-cols-[auto_auto_auto] gap-x-4 font-mono text-[11px]">
              <XorRow label="Result before" byte={previous.mix[0]} />
              <XorRow label="This output" byte={output[0]} />
              <XorRow label="Result now" byte={mix[0]} strong />
            </dl>
          ) : (
            <p className="text-muted-foreground">Nothing to mix yet: the first output is the first result. Go to round 2 to see it.</p>
          )}
          {previous && <p className="text-muted-foreground">Equal bits give 0, different bits give 1.</p>}
        </div>
      </div>

      <p className="flex min-h-10 items-start gap-2 text-xs leading-relaxed text-muted-foreground" aria-live={running ? "off" : "polite"}>
        {last ? (
          <>
            <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <strong className="text-foreground">This result is the example&apos;s seed</strong>, the same 64 bytes shown on the page. A wallet does this once, in a moment. Someone guessing your words has to do all 2,048 rounds for every guess.
            </span>
          </>
        ) : (
          <>
            <ArrowRightIcon className="mt-0.5 size-4 shrink-0" />
            <span>These are the real values for the public example words, calculated in your browser. Your wallet&apos;s words and seed are never sent here.</span>
          </>
        )}
      </p>
    </>
  )
}

const Stage = ({ n, title, children }: { n: number; title: string; children: React.ReactNode }) => (
  <section className="flex min-w-0 flex-col gap-2 [&>div]:flex-1">
    <h3 className="flex items-center gap-2 text-xs font-medium">
      <span className="flex size-5 items-center justify-center rounded-full bg-foreground font-mono text-[10px] text-background">{n}</span>
      {title}
    </h3>
    {children}
  </section>
)

const XorRow = ({ label, byte, strong }: { label: string; byte: number; strong?: boolean }) => (
  <div className={strong ? "col-span-3 grid grid-cols-subgrid border-t pt-1 font-semibold" : "col-span-3 grid grid-cols-subgrid pb-0.5"}>
    <dt className="font-sans">{label}</dt>
    <dd>{hex(byte)}</dd>
    <dd className="tracking-widest">{bin(byte)}</dd>
  </div>
)
