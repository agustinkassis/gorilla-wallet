"use client"

import { useEffect, useState } from "react"
import { ExternalLinkIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { http, useModule } from "@/lib/modules/sdk"
import type { ModuleInit } from "@/lib/modules/types"
import type { ShrincsConfig } from "./manifest"

/** shrincsnet.com/api/p2mr/recent: P2MR spends, newest first; height null = in the mempool */
type Recent = { updated: number; tip: number; txs: { txid: string; outputs: number; value: number; spends: string[]; vsize: number; fee: number; height: number | null; time: number }[] }
type Tripwire = { active: boolean; tripped: boolean; address: string }

const SHOWN = 50
const ago = (s: number) => (s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86_400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86_400)} d ago`)
const count = (kinds: string[]) => [...new Set(kinds)].map((k) => {
  const n = kinds.filter((x) => x === k).length
  return n > 1 ? `${k} ×${n}` : k
})

export default function ShrincsModule() {
  const m = useModule()
  return m && <Shrincs m={m} />
}

function Shrincs({ m }: { m: ModuleInit }) {
  const { recent: recentUrl, tripwire: tripwireUrl } = m.config as ShrincsConfig
  const [recent, setRecent] = useState<Recent | null>(null)
  const [tripwire, setTripwire] = useState<Tripwire | null>(null)
  const [error, setError] = useState<string | null>(null)

  // both refresh every block
  useEffect(() => {
    http.fetch(recentUrl).then((r) => (setRecent(JSON.parse(r.body)), setError(null)), (e: Error) => setError(e.message))
    http.fetch(tripwireUrl).then((r) => setTripwire(JSON.parse(r.body)), () => {})
  }, [recentUrl, tripwireUrl, m.info.height])

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {tripwire?.tripped ? <ShieldAlertIcon className="text-destructive" /> : <ShieldCheckIcon className="text-emerald-600 dark:text-emerald-400" />}
            P-521 Tripwire {tripwire ? (tripwire.tripped ? "tripped" : "intact") : "…"}
          </CardTitle>
          <CardDescription>
            {tripwire?.tripped
              ? "Someone spent the Tripwire output, so P-521 is considered broken: P2MR ECC leaves (0xc4) are no longer valid. PQC leaves (0xc2) and HashCover (0xc0) still are."
              : "A P2MR output only a P-521 break could spend. Once spent, ECC leaves (0xc4) stop being valid; PQC (0xc2) and HashCover (0xc0) leaves are unaffected."}
            {tripwire && (
              <a className="ml-1 underline" href={`${m.info.explorer}/address/${tripwire.address}`} target="_blank" rel="noreferrer">
                See it
              </a>
            )}
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Latest P2MR transactions</CardTitle>
          <CardDescription>
            Post-quantum spends on {m.info.label}: P2MR outputs (witness v2, tb1z…) and HashCover tapscripts. {recent && `${recent.txs.length} recent, showing ${Math.min(SHOWN, recent.txs.length)}.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error && <p className="text-sm text-destructive">{error}</p>}
          {!recent && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
          {recent && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Transaction</TableHead>
                  <TableHead>Spends</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                  <TableHead className="text-right">vsize · fee</TableHead>
                  <TableHead className="text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recent.txs.slice(0, SHOWN).map((tx) => (
                  <TableRow key={tx.txid}>
                    <TableCell>
                      <a className="inline-flex items-center gap-1 font-mono text-xs hover:underline" href={`${m.info.explorer}/tx/${tx.txid}`} target="_blank" rel="noreferrer">
                        {tx.txid.slice(0, 10)}…{tx.txid.slice(-6)} <ExternalLinkIcon className="size-3" />
                      </a>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {count(tx.spends).map((k) => (
                          <Badge key={k} variant="outline">
                            {k}
                          </Badge>
                        ))}
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs">{tx.value.toLocaleString()} sats</TableCell>
                    <TableCell className="text-right font-mono text-xs text-muted-foreground">
                      {tx.vsize.toLocaleString()} vB · {tx.fee.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground">
                      {tx.height === null ? "mempool" : `#${tx.height}`} · {ago(recent.updated - tx.time)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
