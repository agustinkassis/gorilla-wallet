import { Suspense } from "react"
import { UtxoPage } from "./utxo-page"

// Cache Components needs at least one; real outpoints render at request time
export function generateStaticParams() {
  return [{ outpoint: "none" }]
}

/** One unspent coin: what it costs to spend through each path, the SHRINCS budget it draws on, its leaves. */
export default function Page({ params }: PageProps<"/utxos/[outpoint]">) {
  return <Suspense>{params.then(({ outpoint }) => <UtxoPage outpoint={decodeURIComponent(outpoint).toLowerCase()} />)}</Suspense>
}
