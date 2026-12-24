"use client"

import { useEffect, useState } from "react"
import { ExternalLinkIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { http, useModule } from "@/lib/modules/sdk"
import type { ModuleInit } from "@/lib/modules/types"
import type { ShrincsConfig } from "./manifest"

/** shrincsnet.com/api/p2mr/recent: P2MR spends, newest first; height null = in the mempool */
type Recent = { updated: number; tip: number; txs: { txid: string; outputs: number; value: number; keys: string[]; vsize: number; fee: number; height: number | null; time: number }[] }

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
  const { recent: recentUrl } = m.config as ShrincsConfig
  const [recent, setRecent] = useState<Recent | null>(null)
  const [error, setError] = useState<string | null>(null)

  // refreshes every block
  useEffect(() => {
    http.fetch(recentUrl).then((r) => (setRecent(JSON.parse(r.body)), setError(null)), (e: Error) => setError(e.message))
  }, [recentUrl, m.info.height])

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Latest P2MR transactions</CardTitle>
          <CardDescription>
            Post-quantum spends on {m.info.label}: P2MR outputs (witness v2, tb1z…) and Hashstone leaves. {recent && `${recent.txs.length} recent, showing ${Math.min(SHOWN, recent.txs.length)}.`}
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
                  <TableHead>Signed with</TableHead>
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
                        {count(tx.keys).map((k) => (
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
