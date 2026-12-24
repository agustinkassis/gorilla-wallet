// SHRINCSNET P2MR (witness v2, BIP 360 + doc/p2mr-pqc.md) outputs. New wallets are Hashstone (hashstone.space): leaf
// version 0xc0 with secp256k1, P-521 (66-byte keys) and SHRINCS (OP_CHECKSHRINCS) keys, and the wallet's kind says which:
// - tapscript, "lowest fee": `<secp256k1> CHECKSIG`, and `<SHRINCS> CHECKSHRINCS` as the fallback (HashCover's leaves)
// - double: `<secp256k1> CHECKSIGVERIFY <P-521> CHECKSIG`, and the three-signature leaf as the fallback
// - always: one leaf, `<secp256k1> CHECKSIGVERIFY <P-521> CHECKSIGVERIFY <SHRINCS> CHECKSHRINCS`
// Kept for wallets made with it, no longer offered:
// - waystone (delvingbitcoin.org/t/3789, the Delving proposal revised and renamed: no Tripwire; P-521, SHRINCS or a
//   P-521 + SHRINCS hybrid): ECC 0xc4 `<x-only P-521> OP_CHECKSIG`, PQC 0xc2 `<0x03 ‖ SHRINCS ‖ x-only P-521> OP_CHECKSIG`,
//   signed P521(m) ‖ SHRINCS(m ‖ P521 sig) ‖ hash type, so it stays safe whether P-521 or SHRINCS breaks. SHRINCSNET
//   still runs the earlier Delving design: its 0xc2 has no P-521-only key type (0x02 is anyone-can-spend), so the
//   P-521-only path is its 0xc4 leaf, which SHRINCSNET's Tripwire (Waystone has none) would disable. Waystone's own
//   encoding isn't specified yet: 0x03 is SHRINCSNET's.
// The "delving" scheme (0xc2 `<0x01 ‖ SHRINCS>` + 0xc4) is gone: a wallet made with it picks again (lib/server/wallets).
// The ECC keys change with every address (BIP 32 for secp256k1, lib/p521 child keys for P-521); the SHRINCS key is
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

export type P2mrScheme = "tapscript" | "double" | "always" | "waystone"
/** `ecc`: what signs an everyday spend (none for always); `pqc`: what signs through the SHRINCS leaf */
export const P2MR_SCHEMES: Record<P2mrScheme, { name: string; label: string; ecc: string; pqc: string; detail: string }> = {
  double: { name: "Double protection", label: "Double protection (secp256k1 + P-521, SHRINCS fallback)", ecc: "secp256k1 + P-521", pqc: "secp256k1 + P-521 + SHRINCS", detail: "Hashstone: secp256k1 + P-521 leaf, secp256k1 + P-521 + SHRINCS leaf" },
  tapscript: { name: "Lowest fee", label: "Lowest fee (secp256k1, SHRINCS fallback)", ecc: "secp256k1", pqc: "SHRINCS", detail: "Hashstone: secp256k1 leaf, SHRINCS leaf" },
  always: { name: "Always SHRINCS", label: "Always SHRINCS (secp256k1 + P-521 + SHRINCS)", ecc: "", pqc: "secp256k1 + P-521 + SHRINCS", detail: "Hashstone: a single secp256k1 + P-521 + SHRINCS leaf" },
  waystone: { name: "Waystone", label: "Waystone (P-521 + SHRINCS hybrid)", ecc: "P-521", pqc: "P-521 + SHRINCS", detail: "no Tripwire: 0xc2 P-521 + SHRINCS hybrid, + P-521 alone (SHRINCSNET's 0xc4)" },
}
/** Schemes with a P-521 key (an account key in P2mrKeys.p521) */
export const usesP521 = (scheme: P2mrScheme) => scheme !== "tapscript"
/** The signing paths a wallet has, the one it uses unless told otherwise first */
export const p2mrModes = (scheme: P2mrScheme): P2mrMode[] =>
  scheme === "always" ? ["stateful", "stateless"] : scheme === "waystone" ? ["stateful", "stateless", "ecc"] : ["ecc", "stateful", "stateless"]
/** A 0xc2 leaf of key type 0x03 (`OP_PUSHDATA1 115 0x03 …`): its signatures start with a 132-byte P-521 one */
export const isHybrid = (script: Uint8Array) => script[0] === 0x4c && script[2] === 0x03
/** A wallet's P2MR account keys (public): SHRINCS (48 bytes), and for the schemes with P-521 its account key (67 bytes, compressed). */
export type P2mrKeys = { scheme: P2mrScheme; shrincs: string; p521?: string }
/** Signing paths: SHRINCS stateful (falls back to stateless when used up), SHRINCS stateless, or the everyday (ECC) leaf */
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
  /** a leaf of several keys, in script order: each signs on its own, with its own KEY_VERSION, as a witness item of its own */
  algs?: Alg[]
}
export type Alg = "secp256k1" | "p521" | "shrincs"
/** key_version of each key type in tapscript (0xc0) */
export const KEY_VERSION: Record<Alg, number> = { secp256k1: 0, p521: 4, shrincs: 3 }
const TAPSCRIPT_CTX = utf8ToBytes("bitcoin/tapscript")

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

/** The ECC public keys of one address: x-only secp256k1 (32 bytes), and P-521 (66 bytes: x-only for waystone, else packed) */
export type EccKeys = { secp256k1: Uint8Array; p521?: Uint8Array }

/** `<key> op` for each key: all but the last must be VERIFY ops */
const keysLeaf = (algs: Alg[], keys: Record<Alg, Uint8Array | undefined>): Leaf => ({
  version: 0xc0,
  script: concatBytes(
    ...algs.map((alg, i) => {
      const op = alg === "shrincs" ? 0xd2 : i < algs.length - 1 ? 0xad : 0xac
      return concatBytes(Uint8Array.of(keys[alg]!.length), keys[alg]!, Uint8Array.of(op))
    }),
  ),
  keyVersion: KEY_VERSION[algs[algs.length - 1]],
  hashType: 0,
  ctx: TAPSCRIPT_CTX,
  algs,
})

/** The leaves of an address, given its ECC keys. `ecc` is the everyday one: an "always" wallet has none. */
export function p2mrTree(keys: P2mrKeys, ecc: EccKeys) {
  const all = { ...ecc, p521: ecc.p521, shrincs: hexToBytes(keys.shrincs) }
  const { p521 } = all
  const leaves: { ecc?: Leaf; pqc: Leaf } = {
    tapscript: () => ({ ecc: keysLeaf(["secp256k1"], all), pqc: keysLeaf(["shrincs"], all) }),
    double: () => ({ ecc: keysLeaf(["secp256k1", "p521"], all), pqc: keysLeaf(["secp256k1", "p521", "shrincs"], all) }),
    always: () => ({ pqc: keysLeaf(["secp256k1", "p521", "shrincs"], all) }),
    waystone: () => ({
      ecc: { version: 0xc4, script: concatBytes(Uint8Array.of(66), p521!, Uint8Array.of(0xac)), keyVersion: 0, hashType: 0 },
      pqc: { version: 0xc2, script: concatBytes(Uint8Array.of(0x4c, 115, 0x03), all.shrincs, p521!, Uint8Array.of(0xac)), keyVersion: 0x03, hashType: 1, ctx: new Uint8Array() },
    }),
  }[keys.scheme]()
  const a = leaves.ecc && leafHash(leaves.ecc)
  const b = leafHash(leaves.pqc)
  const control = (leaf: Leaf, sibling?: Uint8Array) => ({ ...leaf, control: concatBytes(Uint8Array.of(leaf.version | 1), sibling ?? new Uint8Array()) })
  return {
    script: concatBytes(Uint8Array.of(0x52, 32), a ? tapBranch(a, b) : b),
    ecc: leaves.ecc && control(leaves.ecc, b),
    pqc: control(leaves.pqc, a),
  }
}
export type P2mrTree = ReturnType<typeof p2mrTree>

/** The leaf `mode` signs through */
export function leafFor(tree: P2mrTree, mode: P2mrMode) {
  const leaf = mode === "ecc" ? tree.ecc : tree.pqc
  if (!leaf) throw new Error("This wallet signs every spend with SHRINCS: it has no other leaf")
  return leaf
}

/** The ECC keys of address (change, index) from the account xpub (and the P-521 account key). */
export function eccKeysAt(keys: P2mrKeys, xpub: string, change: number, index: number): EccKeys {
  const account = HDKey.fromExtendedKey(xpub)
  const secp256k1 = account.deriveChild(change).deriveChild(index).publicKey!.slice(1)
  if (!usesP521(keys.scheme)) return { secp256k1 }
  const child = keys.scheme === "waystone" ? p521.childPublic : p521.childPacked
  return { secp256k1, p521: child(hexToBytes(keys.p521!), account.chainCode!, change, index) }
}

export const p2mrAt = (keys: P2mrKeys, xpub: string, change: number, index: number) => p2mrTree(keys, eccKeysAt(keys, xpub, change, index))

export const p2mrAddress = (script: Uint8Array, hrp: string) => bech32m.encode(hrp, [2, ...bech32m.toWords(script.slice(2))])

// Secret material: a hash of the BIP 39 seed (words + passphrase) and the account path. No secp256k1 key in between,
// so a quantum attacker who breaks the xpub (or any address key) learns nothing of the SHRINCS or P-521 secrets.
const seedSecret = (seed: Uint8Array, what: string, path: string) => hmac(sha512, seed, utf8ToBytes(`Gorilla/${what} ${path}`))
/** double and always have SHRINCS keys of their own: the same words restored as another kind can't see the counters the
 * first one used on chain, and would sign twice with a one-time key. */
export const shrincsSeedLabel = (scheme: P2mrScheme) => (scheme === "double" || scheme === "always" ? `SHRINCS seed (${scheme})` : "SHRINCS seed")
export const shrincsSeed = (seed: Uint8Array, path: string, scheme: P2mrScheme = "tapscript") => seedSecret(seed, shrincsSeedLabel(scheme), path).slice(0, 48)
export const p521AccountSecret = (seed: Uint8Array, path: string) => p521.secretFrom(seedSecret(seed, "P-521 account", path))

/**
 * BIP 341/342 signature message of a script path spend (no annex, no OP_CODESEPARATOR), with the leaf's key_version
 * and hash type: SIGHASH_DEFAULT or SIGHASH_ALL only. txids in display order (as scure's getInput().txid).
 */
export function p2mrSighash(
  tx: { version: number; lockTime: number; inputs: { txid: Uint8Array; index: number; sequence: number }[]; outputs: { amount: bigint; script: Uint8Array }[] },
  index: number,
  spent: { amount: bigint; script: Uint8Array }[],
  leaf: Pick<Leaf, "version" | "script" | "keyVersion" | "hashType">,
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

/** The witness of one input spent through `mode` (stateful: at SHRINCS counter `used`), in bytes: each signature, their
 * sum (with waystone's hash type), and how they split into witness items. */
export function p2mrWitnessParts(scheme: P2mrScheme, mode: P2mrMode, used: number) {
  const ecc = mode === "ecc"
  const shrincs = ecc ? 0 : signatureSize(SHRINCS_STRUCTURE, mode === "stateless" ? null : used)
  const p521 = usesP521(scheme) ? 132 : 0
  const schnorr = scheme === "double" || scheme === "always" || (ecc && scheme === "tapscript") ? 64 : 0
  // bottom of the stack first: the script checks the first key against the last item
  const items = scheme === "waystone" ? [p521 + (ecc ? 0 : shrincs + 1)] : [shrincs, p521, schnorr].filter(Boolean)
  const script = { tapscript: ecc ? 34 : 50, double: ecc ? 102 : 152, always: 152, waystone: ecc ? 68 : 118 }[scheme]
  return { shrincs, p521, schnorr, items, sig: items.reduce((n, x) => n + x, 0), script, control: scheme === "always" ? 1 : 33 }
}

/** Serialized size of a witness of items of these sizes */
export const witnessSize = (items: number[]) => items.reduce((n, x) => n + compactSize(x).length + x, compactSize(items.length).length)

/** Witness bytes of one input spent through `mode` (stateful: at SHRINCS counter `used`). */
export function p2mrWitnessSize(scheme: P2mrScheme, mode: P2mrMode, used: number) {
  const { items, script, control } = p2mrWitnessParts(scheme, mode, used)
  return witnessSize([...items, script, control])
}

/** planTx's `p2mr` option for an account with P2MR keys: counters a few ahead, for plans of several inputs */
export const p2mrPlan = (account: { p2mr?: P2mrKeys; shrincsUsed?: number } | undefined, mode: P2mrMode) =>
  account?.p2mr ? { mode, witness: p2mrWitnessSize(account.p2mr.scheme, mode, (account.shrincsUsed ?? 0) + 2) } : undefined

// ---------------------------------------------------------------------------------------------------------------
// Reading spends: any P2MR script-path input, from its witness alone (no wallet keys)

/** What a revealed leaf is. Tapscript (0xc0): secp256k1, OP_CHECKSHRINCS alone (hashcover), P-521 alone (p521tap),
 * secp256k1 + P-521 (double) or with SHRINCS too (triple). 0xc4: P-521 (p521). 0xc2: SHRINCS or hybrid. */
export type P2mrLeafKind = "secp256k1" | "hashcover" | "p521tap" | "double" | "triple" | "p521" | "shrincs" | "hybrid" | "unknown"
const TAPSCRIPT_KINDS: Record<string, P2mrLeafKind> = { secp256k1: "secp256k1", shrincs: "hashcover", p521: "p521tap", "secp256k1 p521": "double", "secp256k1 p521 shrincs": "triple" }

const tail = (sig: Uint8Array) => sig[sig.length - 1]

/** The keys of a tapscript of `<key> CHECKSIGVERIFY … <key> CHECKSIG|CHECKSHRINCS`, in script order; null for any other */
function tapscriptKeys(script: Uint8Array) {
  const out: { alg: Alg; key: Uint8Array }[] = []
  for (let i = 0; i < script.length; ) {
    const alg = ({ 32: "secp256k1", 66: "p521", 48: "shrincs" } as Record<number, Alg>)[script[i]]
    const end = i + 1 + script[i]
    const op = alg === "shrincs" ? 0xd2 : end === script.length - 1 ? 0xac : 0xad
    if (!alg || script[end] !== op) return null
    out.push({ alg, key: script.slice(i + 1, end) })
    i = end + 1
  }
  return out
}

/**
 * Split a P2MR witness [signature…, leaf script, control block] into what it reveals: the leaf (kind, keys, hash type,
 * key_version, SHRINCS context), the signatures, and the Merkle root they prove (so the output it spends).
 * Null for anything else (P2MR has no key path, so every P2MR spend has at least these three items).
 */
export function readP2mrWitness(witness: Uint8Array[] | undefined) {
  if (!witness || witness.length < 3) return null
  const [script, control] = witness.slice(-2)
  if (!(control[0] & 1) || (control.length - 1) % 32) return null
  /** the signatures as witness items, and end to end */
  const items = witness.slice(0, -2)
  const sig = concatBytes(...items)
  const version = control[0] & 0xfe
  /** sibling hashes from the leaf up (this wallet's trees: one, or none when the leaf is the whole tree) */
  const path = Array.from({ length: (control.length - 1) / 32 }, (_, i) => control.slice(1 + 32 * i, 33 + 32 * i))
  const end = script[script.length - 1]
  const keys: { [A in Alg]?: Uint8Array } = {}
  const sigs: { schnorr?: Uint8Array; p521?: Uint8Array; shrincs?: Uint8Array } = {}
  let kind: P2mrLeafKind = "unknown"
  let hashType = 0
  /** each signature's own hash type, in a tapscript leaf */
  const hashTypes: { [A in Alg]?: number } = {}
  let keyVersion = 0
  let ctx: Uint8Array | undefined
  const tap = version === 0xc0 ? tapscriptKeys(script) : null
  const tapKind = tap && TAPSCRIPT_KINDS[tap.map((k) => k.alg).join(" ")]
  if (tap && tapKind && items.length === tap.length && items.every((x) => x.length)) {
    kind = tapKind
    tap.forEach(({ alg, key }, i) => {
      const item = items[items.length - 1 - i] // the first key checks the top of the stack
      const size = alg === "shrincs" ? signatureSizeOf(item[0]) : alg === "p521" ? 132 : 64
      keys[alg] = key
      sigs[alg === "secp256k1" ? "schnorr" : alg] = item.slice(0, size)
      hashTypes[alg] = item.length === size + 1 ? tail(item) : 0
    })
    const last = tap[tap.length - 1].alg
    keyVersion = KEY_VERSION[last]
    hashType = hashTypes[last]!
    if (keys.shrincs) ctx = TAPSCRIPT_CTX
  } else if (items.length > 1) {
    // no other leaf takes more than one signature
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
  /** the hash at each level above the leaf, the last one the root (none when the leaf is the root) */
  const branches = path.reduce<Uint8Array[]>((acc, sib) => [...acc, tapBranch(acc.length ? acc[acc.length - 1] : hash, sib)], [])
  const root = branches.length ? branches[branches.length - 1] : hash
  return {
    items,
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
    hashTypes,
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

/** Each signature of a read witness checked, over the message its key type signs for input `index`. */
export function verifyP2mrWitness(w: P2mrWitness, tx: Parameters<typeof p2mrSighash>[0], index: number, spent: { amount: bigint; script: Uint8Array }[]) {
  const { keys, sigs } = w
  const msg = (alg: Alg) => p2mrSighash(tx, index, spent, w.version === 0xc0 ? { ...w, keyVersion: KEY_VERSION[alg], hashType: w.hashTypes[alg] ?? 0 } : w)
  return {
    schnorr: sigs.schnorr && keys.secp256k1 ? schnorr.verify(sigs.schnorr, msg("secp256k1"), keys.secp256k1) : undefined,
    p521: sigs.p521 && keys.p521 ? (w.version === 0xc0 ? p521.verifyPacked : p521.verify)(keys.p521, sigs.p521, msg("p521")) : undefined,
    // hybrid: SHRINCS signs m ‖ P-521 signature
    shrincs: sigs.shrincs && keys.shrincs ? shrincs.verify(w.kind === "hybrid" ? concatBytes(msg("shrincs"), sigs.p521!) : msg("shrincs"), sigs.shrincs, w.ctx!, keys.shrincs) : undefined,
  }
}

/** p2mrSighash's view of a parsed transaction */
export const sighashTx = (tx: Transaction) => ({
  version: tx.version,
  lockTime: tx.lockTime,
  inputs: Array.from({ length: tx.inputsLength }, (_, i) => ({ txid: tx.getInput(i).txid!, index: tx.getInput(i).index!, sequence: tx.getInput(i).sequence ?? 0xffffffff })),
  outputs: Array.from({ length: tx.outputsLength }, (_, i) => ({ amount: tx.getOutput(i).amount!, script: tx.getOutput(i).script! })),
})
