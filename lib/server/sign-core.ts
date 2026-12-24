import "server-only"
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js"
import { bytesToHex, concatBytes } from "@noble/hashes/utils.js"
import { SigHash, Transaction, bip32Path, p2pkh, p2wpkh } from "@scure/btc-signer"
import { PlanError, depositOf, drivechainScript, hasReplayLockTime, outputRuleError, vsizeOf, type Ctip } from "@/lib/tx"
import { SIGHASH_ALL_UNIFIED, unifiedSighash } from "@/lib/unified-sighash"
import { CHAINS, type Chain } from "@/lib/chains"
import { KEY_VERSION, leafFor, p2mrAt, p2mrSighash, type Alg, type P2mrKeys, type P2mrMode } from "@/lib/p2mr"
import * as p521 from "@/lib/p521"
import * as shrincs from "@/lib/shrincs"

export class SignError extends Error {}

const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])
const MAX_FEE_RATE = 1000 // sat/vB: anything above is almost certainly a mistake

export type SignContext = {
  fingerprint: number
  accountPath: string
  keyFor: (change: number, index: number) => { privateKey: Uint8Array; publicKey: Uint8Array }
  /** the real spent output on `chain` (from the chain, never from the PSBT) */
  prevOut: (txid: string, vout: number) => Promise<{ script?: Uint8Array; amount?: bigint }>
  frozen: Set<string>
  /** BIP300 sidechain `slot` from the enforcer: null when it isn't active, `ctip` null before its first deposit */
  sidechain?: (slot: number) => Promise<{ ctip: Ctip | null } | null>
  /** SHRINCSNET: the account's P2MR keys, secrets, the signing path, and the SHRINCS counter */
  p2mr?: {
    keys: P2mrKeys
    xpub: string
    chainCode: Uint8Array
    shrincsSecret: () => Uint8Array
    p521Secret: () => Uint8Array
    mode: P2mrMode
    /** reserve `n` stateful counters, durably, before any signature leaves: returns the first */
    reserve: (n: number) => Promise<number>
  }
}

/**
 * Signs a PSBT built by lib/tx.ts. Every input must be this wallet's P2WPKH coin on `chain`
 * (checked against the real parent tx, not the PSBT's claims) and not frozen.
 * BIP143 SIGHASH_ALL, or SIGHASH_UNIFIED (0x21) on chains that use it (Blake): chains without it reject those
 * signatures (replay protection). eCash transactions must carry its replay-protection nLockTime.
 * SHRINCSNET coins are P2MR (lib/p2mr): spent through the SHRINCS leaf (stateful: counters reserved first, never reused;
 * past the last one, or on request, stateless) or the everyday one. Each leaf asks for one signature per key in it;
 * waystone's SHRINCS leaf takes a single one, P-521 and a SHRINCS that covers it.
 * A BIP300 deposit (M5) may also spend its sidechain's current treasury, unsigned: the slot must be active (an inactive
 * slot's OP_DRIVECHAIN output is anyone-can-spend), and the new treasury must hold the old one plus the deposit.
 */
export async function signWith(chain: Chain, psbt: Uint8Array, ctx: SignContext) {
  let tx: Transaction
  try {
    tx = Transaction.fromPSBT(psbt, { allowUnknownOutputs: true, allowUnknownInputs: true })
  } catch {
    throw new SignError("Invalid PSBT")
  }
  if (!tx.inputsLength || !tx.outputsLength) throw new SignError("PSBT has no inputs or outputs")
  const lock = CHAINS[chain].replayLockTime
  if (lock && !hasReplayLockTime(tx, lock))
    throw new SignError(`${CHAINS[chain].label} transactions must use nLockTime ${lock} with RBF/non-final inputs (replay protection)`)

  let outSum = 0n
  for (let i = 0; i < tx.outputsLength; i++) {
    const out = tx.getOutput(i)
    if (!out.script || out.amount === undefined) throw new SignError("Malformed output")
    const err = outputRuleError(chain, out.script)
    if (err) throw new SignError(err)
    outSum += out.amount
  }

  let deposit: ReturnType<typeof depositOf>
  try {
    deposit = depositOf(chain, tx)
  } catch (e) {
    throw new SignError((e as PlanError).message)
  }
  let ctip: Ctip | null = null
  if (deposit) {
    if (!ctx.sidechain) throw new SignError(`${CHAINS[chain].label} deposits need a BIP300 enforcer`)
    const sidechain = await ctx.sidechain(deposit.slot)
    if (!sidechain) throw new SignError(`Sidechain slot ${deposit.slot} isn't active on ${CHAINS[chain].label}: the deposit would be lost`)
    ctip = sidechain.ctip
  }
  let treasury: bigint | null = null

  const { fingerprint, frozen } = ctx
  const prefix = bip32Path(ctx.accountPath)
  const p2mr = CHAINS[chain].p2mr ? ctx.p2mr : undefined
  if (CHAINS[chain].p2mr && !p2mr) throw new SignError(`This wallet has no P2MR keys for ${CHAINS[chain].label}`)

  const keys: { i: number; change: number; index: number; privateKey: Uint8Array; publicKey: Uint8Array }[] = []
  const spent: { amount: bigint; script: Uint8Array }[] = []
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i)
    if (!input.txid || input.index === undefined) throw new SignError("Malformed input")
    const txid = bytesToHex(input.txid)
    if (deposit && ctip && txid === ctip.txid && input.index === ctip.vout) {
      // the sidechain's treasury: nobody signs it, its value and script come from the chain
      const prev = await ctx.prevOut(txid, input.index).catch(() => ({}) as { script?: Uint8Array; amount?: bigint })
      if (!prev.script || !equalBytes(prev.script, drivechainScript(chain, deposit.slot)) || prev.amount !== BigInt(ctip.value))
        throw new SignError(`Sidechain ${deposit.slot}'s treasury doesn't match ${CHAINS[chain].label}`)
      if (input.finalScriptSig?.length || input.finalScriptWitness?.length) throw new SignError("The sidechain treasury is spent with an empty scriptSig")
      if (!input.nonWitnessUtxo) throw new SignError("The sidechain treasury input needs its parent transaction")
      treasury = prev.amount
      continue
    }
    if (frozen.has(`${txid}:${input.index}`)) throw new SignError(`Coin ${txid.slice(0, 8)}…:${input.index} is frozen`)
    const derivation = input.bip32Derivation?.find(([, d]) => d.fingerprint === fingerprint)?.[1].path
    const ok =
      derivation?.length === prefix.length + 2 &&
      prefix.every((x, j) => derivation[j] === x) &&
      derivation[prefix.length] <= 1 &&
      derivation[prefix.length + 1] < 0x80000000
    if (!ok) throw new SignError("Input is not from this wallet")
    const [change, index] = [derivation[prefix.length], derivation[prefix.length + 1]]
    const key = ctx.keyFor(change, index)
    const script = p2mr ? p2mrAt(p2mr.keys, p2mr.xpub, change, index).script : p2wpkh(key.publicKey).script
    let prev
    try {
      prev = await ctx.prevOut(txid, input.index)
    } catch {
      throw new SignError(`Unknown parent transaction ${txid.slice(0, 8)}… on ${CHAINS[chain].label}`)
    }
    if (!prev.script || prev.amount === undefined || !equalBytes(prev.script, script)) throw new SignError("Input does not belong to this wallet")
    if (!input.witnessUtxo || input.witnessUtxo.amount !== prev.amount || !equalBytes(input.witnessUtxo.script, script))
      throw new SignError("Input amount or script does not match the chain")
    keys.push({ i, change, index, ...key })
    spent.push({ amount: prev.amount, script })
  }
  if (deposit) {
    if (ctip && treasury === null) throw new SignError(`A deposit must spend sidechain ${deposit.slot}'s current treasury (${ctip.txid.slice(0, 8)}…:${ctip.vout})`)
    if (deposit.value <= (treasury ?? 0n)) throw new SignError("A deposit must add to the sidechain's treasury")
  }

  const fee = spent.reduce((s, o) => s + o.amount, treasury ?? 0n) - outSum
  if (fee <= 0n) throw new SignError("Outputs exceed inputs")

  const unsignedTx = () => ({
    version: tx.version,
    lockTime: tx.lockTime,
    inputs: Array.from({ length: tx.inputsLength }, (_, i) => {
      const inp = tx.getInput(i)
      return { txid: inp.txid!, index: inp.index!, sequence: inp.sequence ?? 0xffffffff }
    }),
    outputs: Array.from({ length: tx.outputsLength }, (_, i) => ({ amount: tx.getOutput(i).amount!, script: tx.getOutput(i).script! })),
  })

  if (p2mr) {
    const unsigned = unsignedTx()
    const { mode, keys: p2mrKeys } = p2mr
    keys.forEach((k) => leafFor(p2mrAt(p2mrKeys, p2mr.xpub, k.change, k.index), mode)) // refuse before reserving counters
    const sk = mode === "ecc" ? null : p2mr.shrincsSecret()
    const p521Account = p2mrKeys.p521 ? p2mr.p521Secret() : null
    // after every check above: a reserved counter is never handed out again, even if this signature is never used
    const first = mode === "stateful" ? await p2mr.reserve(keys.length) : null
    keys.forEach(({ i, change, index, privateKey }, n) => {
      const tree = p2mrAt(p2mrKeys, p2mr.xpub, change, index)
      const leaf = leafFor(tree, mode)
      const shrincsSign = (msg: Uint8Array) => {
        const sig = shrincs.sign(msg, leaf.ctx!, sk!, first === null ? null : first + n)
        if (!shrincs.verify(msg, sig, leaf.ctx!, shrincs.publicKeyOf(sk!))) throw new SignError("SHRINCS signature self-check failed")
        return sig
      }
      const p521Child = () => p521.childSecret(p521Account!, p2mr.chainCode, change, index)
      let sigs: Uint8Array[]
      if (leaf.algs) {
        const sign: Record<Alg, (msg: Uint8Array) => Uint8Array> = {
          secp256k1: (msg) => {
            const sig = schnorr.sign(msg, privateKey, crypto.getRandomValues(new Uint8Array(32)))
            if (!schnorr.verify(sig, msg, leaf.script.slice(1, 33))) throw new SignError("Signature self-check failed")
            return sig
          },
          p521: (msg) => p521.signPacked(p521Child(), msg), // self-checked
          shrincs: shrincsSign,
        }
        // the first key in the script checks the top of the stack: the last signature
        sigs = leaf.algs.map((alg) => sign[alg](p2mrSighash(unsigned, i, spent, { ...leaf, keyVersion: KEY_VERSION[alg] }))).reverse()
      } else {
        // waystone: P521(m), then SHRINCS(m ‖ P521(m)), so SHRINCS also covers the P-521 signature (non-malleable)
        const msg = p2mrSighash(unsigned, i, spent, leaf)
        const e = p521.sign(p521Child(), msg) // self-checked
        sigs = [mode === "ecc" ? e : concatBytes(e, shrincsSign(concatBytes(msg, e)), Uint8Array.of(leaf.hashType))]
      }
      tx.updateInput(i, { finalScriptWitness: [...sigs, leaf.script, leaf.control] }, true)
    })
  } else if (!CHAINS[chain].unifiedSighash) {
    for (const { i, privateKey } of keys) {
      const declared = tx.getInput(i).sighashType
      if (declared !== undefined && declared !== SigHash.ALL) throw new SignError(`${CHAINS[chain].label} inputs must use SIGHASH_ALL`)
      tx.signIdx(privateKey, i, [SigHash.ALL])
      tx.finalizeIdx(i) // ours only: the treasury stays as it is
    }
  } else {
    const unsigned = unsignedTx()
    for (const { i, privateKey, publicKey } of keys) {
      const hash = unifiedSighash(unsigned, i, spent, SIGHASH_ALL_UNIFIED, 1, p2pkh(publicKey).script)
      const der = secp256k1.sign(hash, privateKey, { prehash: false, lowS: true, format: "der" })
      if (!secp256k1.verify(der, hash, publicKey, { prehash: false, format: "der" })) throw new SignError("Signature self-check failed")
      tx.updateInput(i, { finalScriptWitness: [concatBytes(der, Uint8Array.of(SIGHASH_ALL_UNIFIED)), publicKey] }, true)
    }
  }

  const vsize = vsizeOf(tx)
  if (Number(fee) / vsize > MAX_FEE_RATE) throw new SignError(`Fee rate above ${MAX_FEE_RATE} sat/vB refused`)
  return { hex: tx.hex, txid: tx.id, fee: Number(fee), vsize }
}
