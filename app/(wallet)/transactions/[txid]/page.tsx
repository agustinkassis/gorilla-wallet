import { Suspense } from "react"
import { TxPage } from "./tx-page"

// Cache Components needs at least one; real txids render at request time
export function generateStaticParams() {
  return [{ txid: "none" }]
}

/** One transaction: how each P2MR input unlocked its output (leaf, Merkle proof, SHRINCS / P-521 signatures). */
export default function Page({ params }: PageProps<"/transactions/[txid]">) {
  return <Suspense>{params.then(({ txid }) => <TxPage txid={txid.toLowerCase()} />)}</Suspense>
}
