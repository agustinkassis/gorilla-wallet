import { Suspense } from "react"
import { AddressPage } from "./address-page"

// Cache Components needs at least one; real addresses render at request time
export function generateStaticParams() {
  return [{ address: "none" }]
}

/** One of the wallet's addresses: its P2MR leaves, spend paths and SHRINCS signatures (SHRINCSNET). */
export default function Page({ params }: PageProps<"/addresses/[address]">) {
  return <Suspense>{params.then(({ address }) => <AddressPage address={decodeURIComponent(address)} />)}</Suspense>
}
