// SHRINCSNET P2MR (witness v2, BIP 360 + doc/p2mr-pqc.md) outputs of two leaves, per address:
// - tapscript (HashCover, leaf version 0xc0): `<x-only secp256k1> OP_CHECKSIG` and `<SHRINCS> OP_CHECKSHRINCS`
// - delving (separate leaf types for ECC and PQC): ECC 0xc4 `<x-only P-521> OP_CHECKSIG`, PQC 0xc2 `<0x01 ‖ SHRINCS> OP_CHECKSIG`
// The ECC key changes with every address (BIP 32 for secp256k1, lib/p521 child keys for P-521); the SHRINCS key is
// the account's, so its stateful counter is one per wallet.
import { HDKey } from "@scure/bip32"
import { bech32m } from "@scure/base"
import { hmac } from "@noble/hashes/hmac.js"
import { sha256, sha512 } from "@noble/hashes/sha2.js"
import { concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import * as p521 from "@/lib/p521"
import { signatureSize, type Structure } from "@/lib/shrincs"

export type P2mrScheme = "tapscript" | "delving"
export const P2MR_SCHEMES: Record<P2mrScheme, { label: string; ecc: string; detail: string }> = {
  tapscript: { label: "Tapscript (HashCover)", ecc: "secp256k1", detail: "leaf 0xc0: secp256k1 + SHRINCS (OP_CHECKSHRINCS)" },
  delving: { label: "Delving (PQC + ECC leaves)", ecc: "P-521", detail: "leaves 0xc2 SHRINCS + 0xc4 P-521 (off once the Tripwire trips)" },
}
/** A wallet's P2MR account keys (public): SHRINCS (48 bytes), and for delving the P-521 account key (67 bytes, compressed). */
export type P2mrKeys = { scheme: P2mrScheme; shrincs: string; p521?: string }
/** Signing paths: SHRINCS stateful (falls back to stateless when used up), SHRINCS stateless, or the ECC leaf */
export type P2mrMode = "stateful" | "stateless" | "ecc"

/** One stateful key per wallet: an unbalanced FXMSS tree of depth 64, so 65 stateful signatures (548 to 1563 bytes). */
export const SHRINCS_STRUCTURE: Structure = [0, 64]
export const SHRINCS_STATEFUL = SHRINCS_STRUCTURE[1] + 1

export type Leaf = {
  version: number
  script: Uint8Array
  /** BIP 342 key_version of its signature message */
  keyVersion: number
  /** hash type in the message and appended to the signature (0xc2: mandatory ALL); 0 = SIGHASH_DEFAULT, not appended */
  hashType: number
  /** SHRINCS context */
  ctx?: Uint8Array
}

const tagged = (tag: string, ...data: Uint8Array[]) => {
  const t = sha256(utf8ToBytes(tag))
  return sha256(concatBytes(t, t, ...data))
}
const compactSize = (n: number) => (n < 0xfd ? Uint8Array.of(n) : Uint8Array.of(0xfd, n & 0xff, n >> 8))
const leafHash = (leaf: Leaf) => tagged("TapLeaf", Uint8Array.of(leaf.version), compactSize(leaf.script.length), leaf.script)
/** a < b, byte-wise (TapBranch sorts its children) */
const before = (a: Uint8Array, b: Uint8Array) => {
  const i = a.findIndex((x, j) => x !== b[j])
  return i >= 0 && a[i] < b[i]
}

/** The two leaves of an address, given its ECC key (32-byte x-only secp256k1 or 66-byte x-only P-521). */
export function p2mrTree(keys: P2mrKeys, eccKey: Uint8Array) {
  const shrincs = hexToBytes(keys.shrincs)
  const [ecc, pqc]: Leaf[] =
    keys.scheme === "tapscript"
      ? [
          { version: 0xc0, script: concatBytes(Uint8Array.of(32), eccKey, Uint8Array.of(0xac)), keyVersion: 0, hashType: 0 },
          { version: 0xc0, script: concatBytes(Uint8Array.of(48), shrincs, Uint8Array.of(0xd2)), keyVersion: 3, hashType: 0, ctx: utf8ToBytes("bitcoin/tapscript") },
        ]
      : [
          { version: 0xc4, script: concatBytes(Uint8Array.of(66), eccKey, Uint8Array.of(0xac)), keyVersion: 0, hashType: 0 },
          { version: 0xc2, script: concatBytes(Uint8Array.of(49, 0x01), shrincs, Uint8Array.of(0xac)), keyVersion: 0x01, hashType: 1, ctx: new Uint8Array() },
        ]
  const [a, b] = [leafHash(ecc), leafHash(pqc)]
  const root = before(a, b) ? tagged("TapBranch", a, b) : tagged("TapBranch", b, a)
  return {
    script: concatBytes(Uint8Array.of(0x52, 32), root),
    ecc: { ...ecc, control: concatBytes(Uint8Array.of(ecc.version | 1), b) },
    pqc: { ...pqc, control: concatBytes(Uint8Array.of(pqc.version | 1), a) },
  }
}
export type P2mrTree = ReturnType<typeof p2mrTree>

/** The ECC key of address (change, index) from the account xpub (and, for delving, the P-521 account key). */
export function eccKeyAt(keys: P2mrKeys, xpub: string, change: number, index: number) {
  const account = HDKey.fromExtendedKey(xpub)
  if (keys.scheme === "tapscript") return account.deriveChild(change).deriveChild(index).publicKey!.slice(1)
  return p521.childPublic(hexToBytes(keys.p521!), account.chainCode!, change, index)
}

export const p2mrAt = (keys: P2mrKeys, xpub: string, change: number, index: number) => p2mrTree(keys, eccKeyAt(keys, xpub, change, index))

export const p2mrAddress = (script: Uint8Array, hrp: string) => bech32m.encode(hrp, [2, ...bech32m.toWords(script.slice(2))])

// Secret material: a hash of the BIP 39 seed (words + passphrase) and the account path. No secp256k1 key in between,
// so a quantum attacker who breaks the xpub (or any address key) learns nothing of the SHRINCS or P-521 secrets.
const seedSecret = (seed: Uint8Array, what: string, path: string) => hmac(sha512, seed, utf8ToBytes(`Gorilla/${what} ${path}`))
export const shrincsSeed = (seed: Uint8Array, path: string) => seedSecret(seed, "SHRINCS seed", path).slice(0, 48)
export const p521AccountSecret = (seed: Uint8Array, path: string) => p521.secretFrom(seedSecret(seed, "P-521 account", path))

/**
 * BIP 341/342 signature message of a script path spend (no annex, no OP_CODESEPARATOR), with the leaf's key_version
 * and hash type: SIGHASH_DEFAULT or SIGHASH_ALL only. txids in display order (as scure's getInput().txid).
 */
export function p2mrSighash(
  tx: { version: number; lockTime: number; inputs: { txid: Uint8Array; index: number; sequence: number }[]; outputs: { amount: bigint; script: Uint8Array }[] },
  index: number,
  spent: { amount: bigint; script: Uint8Array }[],
  leaf: Leaf,
) {
  if (leaf.hashType > 1) throw new Error("Only SIGHASH_DEFAULT and SIGHASH_ALL")
  const u32 = (n: number) => Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
  const u64 = (n: bigint) => Uint8Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn))
  const varBytes = (b: Uint8Array) => concatBytes(compactSize(b.length), b)
  const all = <T>(list: T[], f: (x: T) => Uint8Array) => sha256(concatBytes(...list.map(f)))
  return tagged(
    "TapSighash",
    Uint8Array.of(0, leaf.hashType),
    u32(tx.version),
    u32(tx.lockTime),
    all(tx.inputs, (i) => concatBytes(i.txid.slice().reverse(), u32(i.index))),
    all(spent, (s) => u64(s.amount)),
    all(spent, (s) => varBytes(s.script)),
    all(tx.inputs, (i) => u32(i.sequence)),
    all(tx.outputs, (o) => concatBytes(u64(o.amount), varBytes(o.script))),
    Uint8Array.of(2), // script path, no annex
    u32(index),
    leafHash(leaf),
    Uint8Array.of(leaf.keyVersion),
    u32(0xffffffff),
  )
}

/** The stateful counter a SHRINCS signature (of SHRINCS_STRUCTURE) used, or null if stateless */
export function shrincsCounterOf(sig: Uint8Array) {
  const height = sig[0]
  if (height === 255) return null
  const depth = 255 - height
  const index = sig.subarray(17, 17 + Math.ceil(Math.min(depth, 64) / 8))
  return index.some((b) => b) ? 254 - height : SHRINCS_STRUCTURE[1]
}

/** Witness bytes of one input spent through `mode` (stateful: at SHRINCS counter `used`). */
export function p2mrWitnessSize(scheme: P2mrScheme, mode: P2mrMode, used: number) {
  const ecc = mode === "ecc"
  const sig = ecc ? (scheme === "tapscript" ? 64 : 132) : signatureSize(SHRINCS_STRUCTURE, mode === "stateless" ? null : used) + (scheme === "delving" ? 1 : 0)
  const script = ecc ? (scheme === "tapscript" ? 34 : 68) : scheme === "tapscript" ? 50 : 51
  return 1 + compactSize(sig).length + sig + 1 + script + 1 + 33
}

/** planTx's `p2mr` option for an account with P2MR keys: counters a few ahead, for plans of several inputs */
export const p2mrPlan = (account: { p2mr?: P2mrKeys; shrincsUsed?: number } | undefined, mode: P2mrMode) =>
  account?.p2mr ? { mode, witness: p2mrWitnessSize(account.p2mr.scheme, mode, (account.shrincsUsed ?? 0) + 2) } : undefined
