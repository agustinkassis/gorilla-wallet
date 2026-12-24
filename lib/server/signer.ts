import "server-only"
import { db } from "@/lib/server/db"
import { sidechains } from "@/lib/server/enforcer"
import { SignError, signWith } from "@/lib/server/sign-core"
import { chainFor, type ChainClient } from "@/lib/server/watcher"
import { reserveShrincs, signingAccount } from "@/lib/server/wallets"
import { familyOf, type Chain } from "@/lib/chains"
import { p2mrModes, readP2mrWitness, type P2mrMode } from "@/lib/p2mr"
import { bytesToHex } from "@noble/hashes/utils.js"

export { SignError } from "@/lib/server/sign-core"

/**
 * Sign with a wallet's keys (env seed, or a software seed unlocked by its password, if any, for this call only).
 * Prevouts come from the chain (SQLite raw-tx cache / Electrum), frozen coins from the wallet's labels, sidechain
 * slots and treasuries (deposits) from the chain's BIP300 enforcer.
 */
export async function signPsbt(walletId: string, chain: Chain, psbt: Uint8Array, password?: unknown, sessionClient?: ChainClient, p2mrMode: unknown = "stateful") {
  if (sessionClient && sessionClient.chain !== chain) throw new Error("Signing client is on another chain")
  const [acct, client] = await Promise.all([signingAccount(walletId, familyOf(chain), password), sessionClient ?? chainFor(chain)])
  const frozen = await db.label.findMany({ where: { walletId, chain, type: "output", spendable: false }, select: { ref: true } })
  const { p2mr, ...keys } = acct
  if (p2mr && !p2mrModes(p2mr.keys.scheme).includes(p2mrMode as P2mrMode)) throw new SignError("This wallet has no such P2MR signing path")
  /** One past the highest SHRINCS counter this wallet's spends on the chain show (mempool included) */
  const usedOnChain = async () => {
    const sent = await db.tx.findMany({ where: { walletId, chain, amount: { lt: 0 } }, select: { txid: true } })
    let floor = 0
    for (const { txid } of sent) {
      const tx = await client.getTx(txid)
      for (let i = 0; i < tx.inputsLength; i++) {
        const w = readP2mrWitness(tx.getInput(i).finalScriptWitness)
        if (!w?.keys.shrincs || bytesToHex(w.keys.shrincs) !== p2mr!.keys.shrincs) continue
        if (typeof w.counter === "number") floor = Math.max(floor, w.counter + 1)
      }
    }
    return floor
  }
  return signWith(chain, psbt, {
    ...keys,
    ...(p2mr && { p2mr: { ...p2mr, mode: p2mrMode as P2mrMode, reserve: async (n: number) => reserveShrincs(walletId, n, await usedOnChain()) } }),
    prevOut: async (txid, vout) => (await client.getTx(txid)).getOutput(vout),
    frozen: new Set(frozen.map((l) => l.ref)),
    sidechain: async (slot) => {
      try {
        return (await sidechains(chain)).find((s) => s.slot === slot) ?? null
      } catch (e) {
        throw new SignError((e as Error).message)
      }
    },
  })
}
