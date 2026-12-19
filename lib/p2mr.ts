// SHRINCSNET P2MR (witness v2, BIP 360 + doc/p2mr-pqc.md) outputs of two leaves, per address:
// - tapscript (HashCover, leaf version 0xc0): `<x-only secp256k1> OP_CHECKSIG` and `<SHRINCS> OP_CHECKSHRINCS`
// - waystone (delvingbitcoin.org/t/3789, the Delving proposal revised and renamed: no Tripwire; P-521, SHRINCS or a
//   P-521 + SHRINCS hybrid): ECC 0xc4 `<x-only P-521> OP_CHECKSIG`, PQC 0xc2 `<0x03 ‖ SHRINCS ‖ x-only P-521> OP_CHECKSIG`,
//   signed P521(m) ‖ SHRINCS(m ‖ P521 sig) ‖ hash type, so it stays safe whether P-521 or SHRINCS breaks. SHRINCSNET
//   still runs the earlier Delving design: its 0xc2 has no P-521-only key type (0x02 is anyone-can-spend), so the
//   P-521-only path is its 0xc4 leaf, which SHRINCSNET's Tripwire (Waystone has none) would disable. Waystone's own
//   encoding isn't specified yet: 0x03 is SHRINCSNET's.
// The "delving" scheme (0xc2 `<0x01 ‖ SHRINCS>` + 0xc4) is gone: a wallet made with it picks again (lib/server/wallets).
// The ECC key changes with every address (BIP 32 for secp256k1, lib/p521 child keys for P-521); the SHRINCS key is
// the account's, so its stateful counter is one per wallet.
import { HDKey } from "@scure/bip32"
import type { Transaction } from "@scure/btc-signer"
import { schnorr } from "@noble/curves/secp256k1.js"
import { bech32m } from "@scure/base"
import { hmac } from "@noble/hashes/hmac.js"
import { sha256, sha512 } from "@noble/hashes/sha2.js"
import { concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import * as p521 from "@/lib/p521"
import * as shrincs from "@/lib/shrincs"
import { signatureSize, signatureSizeOf, type Structure } from "@/lib/shrincs"

export type P2mrScheme = "tapscript" | "waystone"
export const P2MR_SCHEMES: Record<P2mrScheme, { name: string; label: string; ecc: string; detail: string }> = {
  tapscript: { name: "HashCover", label: "HashCover (secp256k1 + SHRINCS)", ecc: "secp256k1", detail: "leaf 0xc0: secp256k1 + SHRINCS (OP_CHECKSHRINCS)" },
  waystone: { name: "Waystone", label: "Waystone (P-521 + SHRINCS hybrid)", ecc: "P-521", detail: "no Tripwire: 0xc2 P-521 + SHRINCS hybrid, + P-521 alone (SHRINCSNET's 0xc4)" },
}
/** Schemes whose ECC key is P-521 (an account key in P2mrKeys.p521) */
export const usesP521 = (scheme: P2mrScheme) => scheme !== "tapscript"
/** A 0xc2 leaf of key type 0x03 (`OP_PUSHDATA1 115 0x03 …`): its signatures start with a 132-byte P-521 one */
export const isHybrid = (script: Uint8Array) => script[0] === 0x4c && script[2] === 0x03
/** A wallet's P2MR account keys (public): SHRINCS (48 bytes), and for waystone the P-521 account key (67 bytes, compressed). */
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
/** BIP 341 TapLeaf hash: tagged SHA-256 of version ‖ compact size ‖ script */
export const leafHash = (leaf: { version: number; script: Uint8Array }) => tagged("TapLeaf", Uint8Array.of(leaf.version), compactSize(leaf.script.length), leaf.script)
/** a < b, byte-wise (TapBranch sorts its children) */
const before = (a: Uint8Array, b: Uint8Array) => {
  const i = a.findIndex((x, j) => x !== b[j])
  return i >= 0 && a[i] < b[i]
}

/** BIP 341 TapBranch: tagged SHA-256 of the two child hashes, smaller first */
export const tapBranch = (a: Uint8Array, b: Uint8Array) => (before(a, b) ? tagged("TapBranch", a, b) : tagged("TapBranch", b, a))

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
          { version: 0xc2, script: concatBytes(Uint8Array.of(0x4c, 115, 0x03), shrincs, eccKey, Uint8Array.of(0xac)), keyVersion: 0x03, hashType: 1, ctx: new Uint8Array() },
        ]
  const [a, b] = [leafHash(ecc), leafHash(pqc)]
  const root = tapBranch(a, b)
  return {
    script: concatBytes(Uint8Array.of(0x52, 32), root),
    ecc: { ...ecc, control: concatBytes(Uint8Array.of(ecc.version | 1), b) },
    pqc: { ...pqc, control: concatBytes(Uint8Array.of(pqc.version | 1), a) },
  }
}
export type P2mrTree = ReturnType<typeof p2mrTree>

/** The ECC key of address (change, index) from the account xpub (and, for waystone, the P-521 account key). */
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

/** The stateful counter a SHRINCS signature (of SHRINCS_STRUCTURE) used, or null if stateless; `script` (the leaf's)
 * skips a hybrid's P-521 part */
export function shrincsCounterOf(sig: Uint8Array, script?: Uint8Array) {
  if (script && isHybrid(script)) sig = sig.subarray(132)
  const height = sig[0]
  if (height === 255) return null
  const depth = 255 - height
  const index = sig.subarray(17, 17 + Math.ceil(Math.min(depth, 64) / 8))
  return index.some((b) => b) ? 254 - height : SHRINCS_STRUCTURE[1]
}

/** The three witness items of one input spent through `mode` (stateful: at SHRINCS counter `used`), in bytes. */
export function p2mrWitnessParts(scheme: P2mrScheme, mode: P2mrMode, used: number) {
  const ecc = mode === "ecc"
  const shrincs = signatureSize(SHRINCS_STRUCTURE, mode === "stateless" ? null : used)
  const sig = ecc ? (scheme === "tapscript" ? 64 : 132) : shrincs + { tapscript: 0, waystone: 133 }[scheme]
  const script = ecc ? (scheme === "tapscript" ? 34 : 68) : { tapscript: 50, waystone: 118 }[scheme]
  return { shrincs: ecc ? 0 : shrincs, sig, script, control: 33 }
}

/** Witness bytes of one input spent through `mode` (stateful: at SHRINCS counter `used`). */
export function p2mrWitnessSize(scheme: P2mrScheme, mode: P2mrMode, used: number) {
  const { sig, script, control } = p2mrWitnessParts(scheme, mode, used)
  return 1 + compactSize(sig).length + sig + 1 + script + 1 + control
}

/** planTx's `p2mr` option for an account with P2MR keys: counters a few ahead, for plans of several inputs */
export const p2mrPlan = (account: { p2mr?: P2mrKeys; shrincsUsed?: number } | undefined, mode: P2mrMode) =>
  account?.p2mr ? { mode, witness: p2mrWitnessSize(account.p2mr.scheme, mode, (account.shrincsUsed ?? 0) + 2) } : undefined

// ---------------------------------------------------------------------------------------------------------------
// Reading spends: any P2MR script-path input, from its witness alone (no wallet keys)

/** What a revealed leaf is: tapscript secp256k1 or OP_CHECKSHRINCS (HashCover), 0xc4 P-521, 0xc2 SHRINCS or hybrid */
export type P2mrLeafKind = "secp256k1" | "hashcover" | "p521" | "shrincs" | "hybrid" | "unknown"

const tail = (sig: Uint8Array) => sig[sig.length - 1]

/**
 * Split a P2MR witness [signature, leaf script, control block] into what it reveals: the leaf (kind, keys, hash type,
 * key_version, SHRINCS context), the signatures, and the Merkle root they prove (so the output it spends).
 * Null for anything else (P2MR has no key path, so every P2MR spend has these three items).
 */
export function readP2mrWitness(witness: Uint8Array[] | undefined) {
  if (witness?.length !== 3 || witness[2].length < 33 || (witness[2].length - 1) % 32) return null
  const [sig, script, control] = witness
  const version = control[0] & 0xfe
  /** sibling hashes from the leaf up (this wallet's trees: one) */
  const path = Array.from({ length: (control.length - 1) / 32 }, (_, i) => control.slice(1 + 32 * i, 33 + 32 * i))
  const end = script[script.length - 1]
  const keys: { secp256k1?: Uint8Array; p521?: Uint8Array; shrincs?: Uint8Array } = {}
  const sigs: { schnorr?: Uint8Array; p521?: Uint8Array; shrincs?: Uint8Array } = {}
  let kind: P2mrLeafKind = "unknown"
  let hashType = 0
  let keyVersion = 0
  let ctx: Uint8Array | undefined
  if (version === 0xc0 && script.length === 34 && script[0] === 32 && end === 0xac && sig.length >= 64) {
    kind = "secp256k1"
    keys.secp256k1 = script.slice(1, 33)
    sigs.schnorr = sig.slice(0, 64)
    hashType = sig.length === 65 ? sig[64] : 0
  } else if (version === 0xc0 && script.length === 50 && script[0] === 48 && end === 0xd2 && sig.length) {
    kind = "hashcover"
    keys.shrincs = script.slice(1, 49)
    const size = signatureSizeOf(sig[0])
    sigs.shrincs = sig.slice(0, size)
    hashType = sig.length === size + 1 ? tail(sig) : 0
    keyVersion = 3
    ctx = utf8ToBytes("bitcoin/tapscript")
  } else if (version === 0xc4 && script.length === 68 && script[0] === 66 && end === 0xac && sig.length >= 132) {
    kind = "p521"
    keys.p521 = script.slice(1, 67)
    sigs.p521 = sig.slice(0, 132)
    hashType = sig.length === 133 ? sig[132] : 0
  } else if (version === 0xc2 && script.length === 51 && script[0] === 49 && script[1] === 0x01 && end === 0xac && sig.length > 1) {
    kind = "shrincs"
    keys.shrincs = script.slice(2, 50)
    sigs.shrincs = sig.slice(0, -1)
    hashType = tail(sig)
    keyVersion = 0x01
    ctx = new Uint8Array()
  } else if (version === 0xc2 && script.length === 118 && isHybrid(script) && end === 0xac && sig.length > 133) {
    kind = "hybrid"
    keys.shrincs = script.slice(3, 51)
    keys.p521 = script.slice(51, 117)
    sigs.p521 = sig.slice(0, 132)
    sigs.shrincs = sig.slice(132, -1)
    hashType = tail(sig)
    keyVersion = 0x03
    ctx = new Uint8Array()
  }
  const hash = leafHash({ version, script })
  /** the hash at each level above the leaf, the last one the root */
  const branches = path.reduce<Uint8Array[]>((acc, sib) => [...acc, tapBranch(acc.length ? acc[acc.length - 1] : hash, sib)], [])
  const root = branches[branches.length - 1]
  return {
    sig,
    script,
    control,
    version,
    path,
    branches,
    kind,
    keys,
    sigs,
    hashType,
    keyVersion,
    ctx,
    leafHash: hash,
    root,
    /** the output this spend proves it may unlock */
    scriptPubKey: concatBytes(Uint8Array.of(0x52, 32), root),
    /** SHRINCS stateful counter (in SHRINCS_STRUCTURE), null if stateless, undefined without SHRINCS */
    counter: sigs.shrincs ? shrincsCounterOf(sigs.shrincs) : undefined,
  }
}
export type P2mrWitness = NonNullable<ReturnType<typeof readP2mrWitness>>

/** Each signature of a read witness checked against the signature message `msg` (p2mrSighash of the input). */
export function verifyP2mrWitness(w: P2mrWitness, msg: Uint8Array) {
  const { keys, sigs } = w
  return {
    schnorr: sigs.schnorr && keys.secp256k1 ? schnorr.verify(sigs.schnorr, msg, keys.secp256k1) : undefined,
    p521: sigs.p521 && keys.p521 ? p521.verify(keys.p521, sigs.p521, msg) : undefined,
    // hybrid: SHRINCS signs m ‖ P-521 signature
    shrincs: sigs.shrincs && keys.shrincs ? shrincs.verify(w.kind === "hybrid" ? concatBytes(msg, sigs.p521!) : msg, sigs.shrincs, w.ctx!, keys.shrincs) : undefined,
  }
}

/** p2mrSighash's view of a parsed transaction */
export const sighashTx = (tx: Transaction) => ({
  version: tx.version,
  lockTime: tx.lockTime,
  inputs: Array.from({ length: tx.inputsLength }, (_, i) => ({ txid: tx.getInput(i).txid!, index: tx.getInput(i).index!, sequence: tx.getInput(i).sequence ?? 0xffffffff })),
  outputs: Array.from({ length: tx.outputsLength }, (_, i) => ({ amount: tx.getOutput(i).amount!, script: tx.getOutput(i).script! })),
})
