// SHRINCS (draft BIP 0.2.0, bitcoin/bips#2407): stateful + stateless hash-based signatures, SHA-256 only.
// A port of the reference implementation (shrincs-bip impl/shrincs.py @ 4a01ad55, as vendored by SHRINCSNET in
// test/functional/test_framework/crypto/shrincs.py), checked against it and its vectors in scripts/check-shrincs.ts.
// Naive like the reference (subtrees are recomputed, nothing is cached): a stateless signature is ~1.7M hashes.
//
// Keys: seckey 82 bytes = sk_seed ‖ sk_prf ‖ pk_seed ‖ sl_root ‖ sf_structure(shape, depth) ‖ sf_root; pubkey 48 bytes =
// pk_seed ‖ sl_root ‖ sf_root. Stateful signatures take a counter that must NEVER repeat for a key (it leaks the key);
// without one (or once the FXMSS tree is used up) the signature is stateless.
import { sha256 } from "@noble/hashes/sha2.js"
import { hmac } from "@noble/hashes/hmac.js"
import { concatBytes } from "@noble/hashes/utils.js"

const N = 16
const WOTS_C_BITS = 4
const WOTS_TW_BITS = 4
const LAYERS = 5
const XMSS_HEIGHT = 9
const FORS_HEIGHT = 13
const FORS_COUNT = 10
export const FXMSS_HEIGHT = 255
const BXMSS_MAX_DEPTH = 64
const FXMSS_INDEX_BITS = 64

const ceildiv = (a: number, b: number) => Math.floor((a + b - 1) / b)
const TW_COUNT1 = ceildiv(128, WOTS_TW_BITS) // 32
const TW_CHECKSUM_MAX = TW_COUNT1 * (2 ** WOTS_TW_BITS - 1)
let tw2 = 1
for (let n = 1; n < TW_COUNT1; n++) if (2 ** (WOTS_TW_BITS * n) <= TW_CHECKSUM_MAX) tw2++
const TW_COUNT2 = tw2 // 3
const TW_COUNT = TW_COUNT1 + TW_COUNT2
const TW_SIZE = TW_COUNT * N
const C_COUNT = ceildiv(128, WOTS_C_BITS) // 32
const C_SIZE = C_COUNT * N
const C_SUM = ceildiv((C_COUNT - 1) * (2 ** WOTS_C_BITS - 1) + 2 ** WOTS_C_BITS - 2 ** (WOTS_C_BITS * C_COUNT - 128), 2)
const XMSS_SIG = TW_SIZE + N * XMSS_HEIGHT
const HT_SIG = LAYERS * XMSS_SIG
const FXMSS_SIG_MIN = 2 + C_SIZE + N
const FORS_DIGEST = ceildiv(FORS_COUNT * FORS_HEIGHT, 8)
const FORS_SIG = N * FORS_COUNT * (FORS_HEIGHT + 1)
const TREE_BITS = XMSS_HEIGHT * (LAYERS - 1) // 36: hypertree indexes stay below 2^53, plain numbers
const TREE_BYTES = ceildiv(TREE_BITS, 8)
const LEAF_BYTES = ceildiv(XMSS_HEIGHT, 8)
const SPHX_SIG = N + FORS_SIG + HT_SIG
export const SL_SIGNATURE_SIZE = 1 + SPHX_SIG // 5777
export const SF_SIGNATURE_SIZE_MIN = 1 + N + 1 + FXMSS_SIG_MIN // 548
export const SF_SIGNATURE_SIZE_MAX = 1 + N + 8 + 2 + C_SIZE + N * FXMSS_HEIGHT // 4619
export const UNBALANCED = 0
export const BALANCED = 1

// ADRS types
const WOTS_TW_HASH = 0, WOTS_TW_PK = 1, XMSS_TREE = 2, FORS_TREE = 3, FORS_ROOTS = 4, WOTS_TW_PRF = 5, FORS_PRF = 6
const WOTS_C_HASH = 16, WOTS_C_PK = 17, FXMSS_TREE = 18, WOTS_C_PRF = 21, WOTS_C_GRIND = 22

/** height(1) ‖ index(8, BE) ‖ type(1) ‖ word1 ‖ word2 ‖ word3 (4 each, BE) */
function adrs(height: number, index: bigint | number, type: number, w1 = 0, w2 = 0, w3 = 0) {
  const a = new Uint8Array(22)
  const v = new DataView(a.buffer)
  a[0] = height
  if (typeof index === "bigint") v.setBigUint64(1, index)
  else {
    v.setUint32(1, Math.floor(index / 2 ** 32))
    v.setUint32(5, index >>> 0)
  }
  a[9] = type
  v.setUint32(10, w1)
  v.setUint32(14, w2)
  v.setUint32(18, w3)
  return a
}

const be = (x: bigint | number, n: number) => {
  const out = new Uint8Array(n)
  let v = BigInt(x)
  for (let i = n - 1; i >= 0; i--, v >>= 8n) out[i] = Number(v & 0xffn)
  return out
}
const fromBe = (b: Uint8Array) => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n)
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/** SLH-DSA base_2b, with missing trailing bits read as zero. */
function base2b(x: Uint8Array, b: number, outLen: number) {
  const out = new Array<number>(outLen)
  let j = 0
  let bits = 0
  let total = 0
  for (let o = 0; o < outLen; o++) {
    const refill = ceildiv(b > bits ? b - bits : 0, 8) // once per output, as the reference's range()
    for (let k = 0; k < refill; k++) {
      total = total * 256 + (j < x.length ? x[j] : 0)
      j++
      bits += 8
    }
    bits -= b
    out[o] = Math.floor(total / 2 ** bits)
    total %= 2 ** bits
  }
  return out
}

/** The tweakable hashes of one key: every one starts with the 64-byte block pk_seed ‖ 0^48, hashed once here. */
function hashes(pkSeed: Uint8Array) {
  const mid = sha256.create().update(concatBytes(pkSeed, new Uint8Array(48)))
  const th = (a: Uint8Array, m: Uint8Array) => mid.clone().update(a).update(m).digest().subarray(0, N)
  return {
    /** T_l, T_k, F, H, PRF: sha256(pk_seed ‖ 0^48 ‖ ADRS ‖ M)[:16] */
    th,
    grind: (a: Uint8Array, digest: Uint8Array, counter: number) =>
      mid.clone().update(a.subarray(0, 10)).update(digest).update(new Uint8Array(8)).update(be(counter, 2)).digest().subarray(0, N),
  }
}
type Hashes = ReturnType<typeof hashes>

// WOTS-TW (stateless hypertree one-time keys)

function twChain(h: Hashes, node: Uint8Array, start: number, stop: number, layer: number, tree: number, kp: number, chain: number) {
  for (let j = start; j < stop; j++) node = h.th(adrs(layer, tree, WOTS_TW_HASH, kp, chain, j), node)
  return node
}
function twIndexes(message: Uint8Array) {
  const msg = base2b(message, WOTS_TW_BITS, TW_COUNT1)
  const checksum = TW_CHECKSUM_MAX - msg.reduce((s, x) => s + x, 0)
  const cs = new Array<number>(TW_COUNT2)
  for (let i = 0; i < TW_COUNT2; i++) cs[TW_COUNT2 - 1 - i] = Math.floor(checksum / 2 ** (WOTS_TW_BITS * i)) % 2 ** WOTS_TW_BITS
  return [...msg, ...cs]
}
function twPkGen(h: Hashes, skSeed: Uint8Array, layer: number, tree: number, kp: number) {
  const pk: Uint8Array[] = []
  for (let i = 0; i < TW_COUNT; i++) pk.push(twChain(h, h.th(adrs(layer, tree, WOTS_TW_PRF, kp, i), skSeed), 0, 2 ** WOTS_TW_BITS - 1, layer, tree, kp, i))
  return h.th(adrs(layer, tree, WOTS_TW_PK, kp), concatBytes(...pk))
}
function twSign(h: Hashes, message: Uint8Array, skSeed: Uint8Array, layer: number, tree: number, kp: number) {
  const idx = twIndexes(message)
  return concatBytes(...idx.map((x, i) => twChain(h, h.th(adrs(layer, tree, WOTS_TW_PRF, kp, i), skSeed), 0, x, layer, tree, kp, i)))
}
function twPkFromSig(h: Hashes, sig: Uint8Array, message: Uint8Array, layer: number, tree: number, kp: number) {
  const idx = twIndexes(message)
  const pk = idx.map((x, i) => twChain(h, sig.subarray(i * N, (i + 1) * N), x, 2 ** WOTS_TW_BITS - 1, layer, tree, kp, i))
  return h.th(adrs(layer, tree, WOTS_TW_PK, kp), concatBytes(...pk))
}

// WOTS-C (stateful FXMSS one-time keys, constant-sum by grinding)

function cChain(h: Hashes, node: Uint8Array, start: number, stop: number, height: number, index: bigint, chain: number) {
  for (let j = start; j < stop; j++) node = h.th(adrs(height, index, WOTS_C_HASH, 0, chain, j), node)
  return node
}
function cMap(h: Hashes, digest: Uint8Array, height: number, index: bigint, counter: number) {
  const idx = base2b(h.grind(adrs(height, index, WOTS_C_GRIND), digest, counter), WOTS_C_BITS, C_COUNT)
  return idx.reduce((s, x) => s + x, 0) === C_SUM ? idx : null
}
const cPrf = (h: Hashes, skSeed: Uint8Array, height: number, index: bigint, shape: number, depth: number, i: number) =>
  h.th(adrs(height, index, WOTS_C_PRF, (shape << 24) + (depth << 16), i), skSeed)
function cPkGen(h: Hashes, skSeed: Uint8Array, height: number, index: bigint, shape: number, depth: number) {
  const pk: Uint8Array[] = []
  for (let i = 0; i < C_COUNT; i++) pk.push(cChain(h, cPrf(h, skSeed, height, index, shape, depth, i), 0, 2 ** WOTS_C_BITS - 1, height, index, i))
  return h.th(adrs(height, index, WOTS_C_PK), concatBytes(...pk))
}
function cSign(h: Hashes, digest: Uint8Array, skSeed: Uint8Array, height: number, index: bigint, shape: number, depth: number) {
  for (let counter = 0; counter < 2 ** 16; counter++) {
    const idx = cMap(h, digest, height, index, counter)
    if (idx) return concatBytes(be(counter, 2), ...idx.map((x, i) => cChain(h, cPrf(h, skSeed, height, index, shape, depth, i), 0, x, height, index, i)))
  }
  throw new Error("SHRINCS: WOTS-C grinding exhausted")
}
function cPkFromSig(h: Hashes, sig: Uint8Array, digest: Uint8Array, height: number, index: bigint) {
  const idx = cMap(h, digest, height, index, Number(fromBe(sig.subarray(0, 2))))
  if (!idx) return null
  const pk = idx.map((x, i) => cChain(h, sig.subarray(2 + i * N, 2 + (i + 1) * N), x, 2 ** WOTS_C_BITS - 1, height, index, i))
  return h.th(adrs(height, index, WOTS_C_PK), concatBytes(...pk))
}

// XMSS + hypertree (stateless)

function xmssNode(h: Hashes, skSeed: Uint8Array, index: number, height: number, layer: number, tree: number): Uint8Array {
  if (height === 0) return twPkGen(h, skSeed, layer, tree, index)
  const l = xmssNode(h, skSeed, index * 2, height - 1, layer, tree)
  const r = xmssNode(h, skSeed, index * 2 + 1, height - 1, layer, tree)
  return h.th(adrs(layer, tree, XMSS_TREE, 0, height, index), concatBytes(l, r))
}
function xmssSign(h: Hashes, message: Uint8Array, skSeed: Uint8Array, kp: number, layer: number, tree: number) {
  const auth = Array.from({ length: XMSS_HEIGHT }, (_, j) => xmssNode(h, skSeed, (kp >> j) ^ 1, j, layer, tree))
  return concatBytes(twSign(h, message, skSeed, layer, tree, kp), ...auth)
}
function xmssPkFromSig(h: Hashes, kp: number, sig: Uint8Array, message: Uint8Array, layer: number, tree: number) {
  let node = twPkFromSig(h, sig.subarray(0, TW_SIZE), message, layer, tree, kp)
  for (let k = 0; k < XMSS_HEIGHT; k++) {
    const parent = adrs(layer, tree, XMSS_TREE, 0, k + 1, kp >> (k + 1))
    const sib = sig.subarray(TW_SIZE + k * N, TW_SIZE + (k + 1) * N)
    node = h.th(parent, (kp >> k) % 2 ? concatBytes(sib, node) : concatBytes(node, sib))
  }
  return node
}
const nextTree = (tree: number) => [tree % 2 ** XMSS_HEIGHT, Math.floor(tree / 2 ** XMSS_HEIGHT)] as const
function htSign(h: Hashes, message: Uint8Array, skSeed: Uint8Array, tree: number, leaf: number) {
  const sigs: Uint8Array[] = []
  for (let j = 0; j < LAYERS; j++) {
    const s = xmssSign(h, message, skSeed, leaf, j, tree)
    message = xmssPkFromSig(h, leaf, s, message, j, tree)
    ;[leaf, tree] = nextTree(tree)
    sigs.push(s)
  }
  return concatBytes(...sigs)
}
function htVerify(h: Hashes, message: Uint8Array, sig: Uint8Array, tree: number, leaf: number, slRoot: Uint8Array) {
  for (let j = 0; j < LAYERS; j++) {
    message = xmssPkFromSig(h, leaf, sig.subarray(j * XMSS_SIG, (j + 1) * XMSS_SIG), message, j, tree)
    ;[leaf, tree] = nextTree(tree)
  }
  return eq(message, slRoot)
}

// FORS (stateless few-time layer)

function forsNode(h: Hashes, skSeed: Uint8Array, index: number, height: number, tree: number, kp: number): Uint8Array {
  if (height === 0) return h.th(adrs(0, tree, FORS_TREE, kp, 0, index), h.th(adrs(0, tree, FORS_PRF, kp, 0, index), skSeed))
  const l = forsNode(h, skSeed, index * 2, height - 1, tree, kp)
  const r = forsNode(h, skSeed, index * 2 + 1, height - 1, tree, kp)
  return h.th(adrs(0, tree, FORS_TREE, kp, height, index), concatBytes(l, r))
}
function forsSign(h: Hashes, digest: Uint8Array, skSeed: Uint8Array, tree: number, kp: number) {
  const set = base2b(digest, FORS_HEIGHT, FORS_COUNT)
  const out: Uint8Array[] = []
  for (let i = 0; i < FORS_COUNT; i++) {
    const ti = i * 2 ** FORS_HEIGHT + set[i]
    out.push(h.th(adrs(0, tree, FORS_PRF, kp, 0, ti), skSeed))
    for (let j = 0; j < FORS_HEIGHT; j++) out.push(forsNode(h, skSeed, (ti >> j) ^ 1, j, tree, kp))
  }
  return concatBytes(...out)
}
function forsPkFromSig(h: Hashes, sig: Uint8Array, digest: Uint8Array, tree: number, kp: number) {
  const set = base2b(digest, FORS_HEIGHT, FORS_COUNT)
  const roots: Uint8Array[] = []
  for (let i = 0; i < FORS_COUNT; i++) {
    const off = i * N * (FORS_HEIGHT + 1)
    const ti = i * 2 ** FORS_HEIGHT + set[i]
    let node = h.th(adrs(0, tree, FORS_TREE, kp, 0, ti), sig.subarray(off, off + N))
    for (let j = 0; j < FORS_HEIGHT; j++) {
      const sib = sig.subarray(off + N * (j + 1), off + N * (j + 2))
      node = h.th(adrs(0, tree, FORS_TREE, kp, j + 1, ti >> (j + 1)), (ti >> j) % 2 ? concatBytes(sib, node) : concatBytes(node, sib))
    }
    roots.push(node)
  }
  return h.th(adrs(0, tree, FORS_ROOTS, kp), concatBytes(...roots))
}

// SLH-DSA-style stateless signature

function digestMessage(R: Uint8Array, pkSeed: Uint8Array, slRoot: Uint8Array, m: Uint8Array) {
  const d = sha256(concatBytes(R, pkSeed, sha256(concatBytes(R, pkSeed, slRoot, m)), new Uint8Array(4)))
  const tree = Number(fromBe(d.subarray(FORS_DIGEST, FORS_DIGEST + TREE_BYTES)) % 2n ** BigInt(TREE_BITS))
  const leaf = Number(fromBe(d.subarray(FORS_DIGEST + TREE_BYTES, FORS_DIGEST + TREE_BYTES + LEAF_BYTES)) % 2n ** BigInt(XMSS_HEIGHT))
  return { fors: d.subarray(0, FORS_DIGEST), tree, leaf }
}
const contextualize = (ctx: Uint8Array, m: Uint8Array) => concatBytes(Uint8Array.of(0, ctx.length), ctx, m)

function slhSign(h: Hashes, message: Uint8Array, ctx: Uint8Array, skSeed: Uint8Array, skPrf: Uint8Array, pkSeed: Uint8Array, slRoot: Uint8Array, optRand?: Uint8Array) {
  const m = contextualize(ctx, message)
  const R = hmac(sha256, skPrf, concatBytes(optRand ?? pkSeed, m)).subarray(0, N)
  const { fors, tree, leaf } = digestMessage(R, pkSeed, slRoot, m)
  const forsSig = forsSign(h, fors, skSeed, tree, leaf)
  const forsPk = forsPkFromSig(h, forsSig, fors, tree, leaf)
  return concatBytes(R, forsSig, htSign(h, forsPk, skSeed, tree, leaf))
}
function slhVerify(h: Hashes, message: Uint8Array, sig: Uint8Array, ctx: Uint8Array, pkSeed: Uint8Array, slRoot: Uint8Array) {
  if (sig.length !== SPHX_SIG) return false
  const m = contextualize(ctx, message)
  const R = sig.subarray(0, N)
  const { fors, tree, leaf } = digestMessage(R, pkSeed, slRoot, m)
  const forsPk = forsPkFromSig(h, sig.subarray(N, N + FORS_SIG), fors, tree, leaf)
  return htVerify(h, forsPk, sig.subarray(N + FORS_SIG), tree, leaf, slRoot)
}

// FXMSS (stateful), unbalanced or balanced

function fxmssNode(h: Hashes, skSeed: Uint8Array, index: bigint, height: number, shape: number, depth: number): Uint8Array {
  if (FXMSS_HEIGHT - height === depth || (shape === UNBALANCED && index === 1n)) return cPkGen(h, skSeed, height, index, shape, depth)
  const l = fxmssNode(h, skSeed, index << 1n, height - 1, shape, depth)
  const r = fxmssNode(h, skSeed, (index << 1n) + 1n, height - 1, shape, depth)
  return h.th(adrs(height, index, FXMSS_TREE), concatBytes(l, r))
}
function fxmssSign(h: Hashes, digest: Uint8Array, skSeed: Uint8Array, leaf: bigint, height: number, shape: number, depth: number) {
  const auth = Array.from({ length: FXMSS_HEIGHT - height }, (_, level) => fxmssNode(h, skSeed, (leaf >> BigInt(level)) ^ 1n, height + level, shape, depth))
  return concatBytes(cSign(h, digest, skSeed, height, leaf, shape, depth), ...auth)
}
function fxmssPkFromSig(h: Hashes, leaf: bigint, height: number, sig: Uint8Array, digest: Uint8Array) {
  let node = cPkFromSig(h, sig.subarray(0, 2 + C_SIZE), digest, height, leaf)
  if (!node) return null
  for (let level = 0; level < FXMSS_HEIGHT - height; level++) {
    const anc = leaf >> BigInt(level)
    const sib = sig.subarray(2 + C_SIZE + level * N, 2 + C_SIZE + (level + 1) * N)
    node = h.th(adrs(height + level + 1, anc >> 1n, FXMSS_TREE), anc % 2n ? concatBytes(sib, node) : concatBytes(node, sib))
  }
  return node
}
const leafHash = (R: Uint8Array, pkSeed: Uint8Array, sfRoot: Uint8Array, height: number, index: bigint, m: Uint8Array) => {
  const leaf = concatBytes(Uint8Array.of(height), be(index, 8))
  return sha256(concatBytes(R, pkSeed, sha256(concatBytes(R, pkSeed, sfRoot, leaf, m)), leaf))
}

// SHRINCS

/** [shape, depth]: unbalanced trees sign depth + 1 times, small near the root; balanced ones 2^depth times, equal size. */
export type Structure = readonly [shape: number, depth: number]

const validStructure = ([shape, depth]: Structure) => (shape === UNBALANCED || shape === BALANCED) && depth > 0 && depth <= 255 && !(shape === BALANCED && depth > BXMSS_MAX_DEPTH)

/** seed: 48 random (or derived) bytes. Balanced trees cost 2^depth one-time keys to make: keep them small. */
export function keygen(seed: Uint8Array, structure: Structure) {
  if (seed.length !== 48 || !validStructure(structure)) throw new Error("SHRINCS: invalid seed or FXMSS structure")
  const [skSeed, skPrf, pkSeed] = [seed.subarray(0, 16), seed.subarray(16, 32), seed.subarray(32, 48)]
  const h = hashes(pkSeed)
  const slRoot = xmssNode(h, skSeed, 0, XMSS_HEIGHT, LAYERS - 1, 0)
  const sfRoot = fxmssNode(h, skSeed, 0n, FXMSS_HEIGHT, structure[0], structure[1])
  return { secretKey: concatBytes(skSeed, skPrf, pkSeed, slRoot, Uint8Array.from(structure), sfRoot), publicKey: concatBytes(pkSeed, slRoot, sfRoot) }
}

export const publicKeyOf = (sk: Uint8Array) => concatBytes(sk.subarray(32, 64), sk.subarray(66, 82))

/** The stateful leaf a counter uses, or null past the last one (sign statelessly then). */
export function leafFor([shape, depth]: Structure, counter: number): { index: bigint; height: number } | null {
  if (shape === UNBALANCED) {
    if (counter === depth) return { index: 0n, height: FXMSS_HEIGHT - depth }
    if (counter < depth) return { index: 1n, height: FXMSS_HEIGHT - 1 - counter }
  } else if (depth >= FXMSS_INDEX_BITS || counter < 2 ** depth) return { index: BigInt(counter), height: FXMSS_HEIGHT - depth }
  return null
}

/** Stateful signatures `structure` allows: counters 0 … capacity − 1. */
export const capacity = ([shape, depth]: Structure) => (shape === UNBALANCED ? depth + 1 : 2 ** depth)

/** Size of the signature `counter` makes (stateless: null counter, or past the last leaf). */
export function signatureSize(structure: Structure, counter: number | null) {
  const leaf = counter === null ? null : leafFor(structure, counter)
  if (!leaf) return SL_SIGNATURE_SIZE
  const depth = FXMSS_HEIGHT - leaf.height
  return 1 + N + ceildiv(Math.min(depth, FXMSS_INDEX_BITS), 8) + 2 + C_SIZE + N * depth
}

/** Size of a signature from its first byte (255: stateless, else the stateful leaf's height), hash type not included. */
export function signatureSizeOf(indicator: number) {
  if (indicator === FXMSS_HEIGHT) return SL_SIGNATURE_SIZE
  const depth = FXMSS_HEIGHT - indicator
  return 1 + N + ceildiv(Math.min(depth, FXMSS_INDEX_BITS), 8) + 2 + C_SIZE + N * depth
}

/** The fields of the signature `counter` makes, in order, with their sizes (they add up to signatureSize). */
export function signatureParts(structure: Structure, counter: number | null) {
  const leaf = counter === null ? null : leafFor(structure, counter)
  if (!leaf) return { stateless: true, depth: 0, parts: [["marker", 1], ["R", N], ["fors", FORS_SIG], ["hypertree", HT_SIG]] as const }
  const depth = FXMSS_HEIGHT - leaf.height
  const index = ceildiv(Math.min(depth, FXMSS_INDEX_BITS), 8)
  return { stateless: false, depth, parts: [["height", 1], ["R", N], ["index", index], ["grind", 2], ["wots", C_SIZE], ["auth", N * depth]] as const }
}

/**
 * Sign `message` under `ctx`. `counter`: the next unused stateful counter (the caller stores counter + 1 BEFORE releasing
 * the signature), or null for a stateless signature. `optRand` randomizes stateless signatures (default: deterministic).
 */
export function sign(message: Uint8Array, ctx: Uint8Array, sk: Uint8Array, counter: number | null, optRand?: Uint8Array) {
  if (ctx.length > 255) throw new Error("SHRINCS: context over 255 bytes")
  const [skSeed, skPrf, pkSeed, slRoot, sfRoot] = [sk.subarray(0, 16), sk.subarray(16, 32), sk.subarray(32, 48), sk.subarray(48, 64), sk.subarray(66, 82)]
  const structure: Structure = [sk[64], sk[65]]
  if (sk.length !== 82 || !validStructure(structure)) throw new Error("SHRINCS: invalid secret key")
  const h = hashes(pkSeed)
  const leaf = counter === null ? null : leafFor(structure, counter)
  if (!leaf) return concatBytes(Uint8Array.of(FXMSS_HEIGHT), slhSign(h, concatBytes(sfRoot, message), ctx, skSeed, skPrf, pkSeed, slRoot, optRand))
  const bound = concatBytes(contextualize(ctx, slRoot), message)
  const leafBytes = concatBytes(Uint8Array.of(leaf.height), be(leaf.index, 8))
  const R = hmac(sha256, concatBytes(skPrf, new Uint8Array(48).fill(255)), concatBytes(pkSeed, leafBytes, bound)).subarray(0, N)
  const digest = leafHash(R, pkSeed, sfRoot, leaf.height, leaf.index, bound)
  const depth = FXMSS_HEIGHT - leaf.height
  return concatBytes(Uint8Array.of(leaf.height), R, be(leaf.index, ceildiv(Math.min(depth, FXMSS_INDEX_BITS), 8)), fxmssSign(h, digest, skSeed, leaf.index, leaf.height, structure[0], structure[1]))
}

export function verify(message: Uint8Array, sig: Uint8Array, ctx: Uint8Array, pk: Uint8Array) {
  if (ctx.length > 255 || pk.length !== 48 || !sig.length) return false
  const [pkSeed, slRoot, sfRoot] = [pk.subarray(0, 16), pk.subarray(16, 32), pk.subarray(32, 48)]
  const h = hashes(pkSeed)
  const indicator = sig[0]
  if (indicator === FXMSS_HEIGHT) return slhVerify(h, concatBytes(sfRoot, message), sig.subarray(1), ctx, pkSeed, slRoot)
  if (sig.length < SF_SIGNATURE_SIZE_MIN || sig.length > SF_SIGNATURE_SIZE_MAX) return false
  const R = sig.subarray(1, 17)
  const depth = FXMSS_HEIGHT - indicator
  const indexSize = ceildiv(Math.min(depth, FXMSS_INDEX_BITS), 8)
  const index = fromBe(sig.subarray(17, 17 + indexSize))
  if (depth < FXMSS_INDEX_BITS && index >= 2n ** BigInt(depth)) return false
  const fx = sig.subarray(17 + indexSize)
  if (fx.length !== 2 + C_SIZE + depth * N) return false
  const bound = concatBytes(contextualize(ctx, slRoot), message)
  const root = fxmssPkFromSig(h, index, indicator, fx, leafHash(R, pkSeed, sfRoot, indicator, index, bound))
  return !!root && eq(root, sfRoot)
}
