// Schnorr signatures over NIST P-521, as SHRINCSNET's ECC leaf version (0xc4) checks them: BIP 340 carried over, with
// SHA-512 tagged hashes and 66-byte big-endian numbers (doc/p2mr-pqc.md, test_framework/crypto/p521.py). Checked
// against SHRINCSNET's p521_schnorr_vectors.json in scripts/check-shrincs.ts.
import { p521 } from "@noble/curves/nist.js"
import { sha512 } from "@noble/hashes/sha2.js"
import { shake256 } from "@noble/hashes/sha3.js"
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js"

const Point = p521.Point
const P = 2n ** 521n - 1n
const N = Point.Fn.ORDER
const SIZE = 66

const num = (b: Uint8Array) => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n)
const bytes = (x: bigint, n = SIZE) => {
  const out = new Uint8Array(n)
  for (let i = n - 1; i >= 0; i--, x >>= 8n) out[i] = Number(x & 0xffn)
  return out
}
const tagged = (tag: string, ...data: Uint8Array[]) => {
  const t = sha512(utf8ToBytes(tag))
  return sha512(concatBytes(t, t, ...data))
}
const mod = (a: bigint, m: bigint) => ((a % m) + m) % m
/** 1024 bits reduced modulo the order: no meaningful bias */
const wideScalar = (a: Uint8Array, b: Uint8Array) => mod(num(concatBytes(a, b)), N)

/** x-only public key (66 bytes) of a secret key (66 bytes) */
export const xonly = (secretKey: Uint8Array) => bytes(Point.BASE.multiply(num(secretKey)).toAffine().x)

function liftX(x: bigint) {
  if (x >= P) return null
  try {
    const point = Point.fromBytes(concatBytes(Uint8Array.of(2), bytes(x))) // even Y
    point.assertValidity()
    return point
  } catch {
    return null
  }
}

export function sign(secretKey: Uint8Array, msg: Uint8Array, aux: Uint8Array = crypto.getRandomValues(new Uint8Array(32))) {
  let d = num(secretKey)
  if (d <= 0n || d >= N) throw new Error("P-521: invalid secret key")
  const point = Point.BASE.multiply(d).toAffine()
  if (point.y % 2n) d = N - d
  const pubkey = bytes(point.x)
  const t = tagged("P521Schnorr/aux", bytes(d), aux)
  let k = wideScalar(tagged("P521Schnorr/nonce", Uint8Array.of(0), t, pubkey, msg), tagged("P521Schnorr/nonce", Uint8Array.of(1), t, pubkey, msg))
  if (k === 0n) throw new Error("P-521: zero nonce")
  const R = Point.BASE.multiply(k).toAffine()
  if (R.y % 2n) k = N - k
  const r = bytes(R.x)
  const e = num(tagged("P521Schnorr/challenge", r, pubkey, msg))
  const sig = concatBytes(r, bytes(mod(k + e * d, N)))
  if (!verify(pubkey, sig, msg)) throw new Error("P-521: signature self-check failed")
  return sig
}

export function verify(pubkey: Uint8Array, sig: Uint8Array, msg: Uint8Array) {
  if (pubkey.length !== SIZE || sig.length !== 2 * SIZE) return false
  const point = liftX(num(pubkey))
  const r = num(sig.subarray(0, SIZE))
  const s = num(sig.subarray(SIZE))
  if (!point || r >= P || s >= N) return false
  const e = num(tagged("P521Schnorr/challenge", sig.subarray(0, SIZE), pubkey, msg)) // < 2^512 < n
  let R
  try {
    R = Point.BASE.multiplyUnsafe(s).add(point.multiplyUnsafe(e).negate())
    if (R.is0()) return false
  } catch {
    return false
  }
  const { x, y } = R.toAffine()
  return y % 2n === 0n && x === r
}

// ---------------------------------------------------------------------------------------------------------------
// bip-p521-schnorr ("libp521/v4", packed66), what 66-byte keys in tapscript (leaf 0xc0) use: points are the x coordinate
// with y's parity in the top bit, hashes are SHAKE256 with every field length-prefixed. Checked against the BIP's
// test-vectors.csv in scripts/check-shrincs.ts.

const frame = (b: Uint8Array) => concatBytes(bytes(BigInt(b.length), 8), b)
const expand = (tag: string, ...parts: Uint8Array[]) =>
  shake256(concatBytes(...["libp521/v4", "SHAKE256", tag].map((t) => frame(utf8ToBytes(t))), bytes(BigInt(SIZE), 8), ...parts.map(frame)), { dkLen: SIZE })
type PointT = typeof Point.BASE

function pack(point: PointT) {
  const { x, y } = point.toAffine()
  const out = bytes(x)
  if (y & 1n) out[0] |= 0x80
  return out
}

function unpack(b: Uint8Array): PointT | null {
  if (b.length !== SIZE || b[0] & 0x7e) return null
  const x = b.slice()
  x[0] &= 1
  if (num(x) >= P) return null
  try {
    const point = Point.fromBytes(concatBytes(Uint8Array.of(2 + (b[0] >> 7)), x))
    point.assertValidity()
    return point
  } catch {
    return null
  }
}

/** packed public key (66 bytes) of a secret key (66 bytes) */
export const packedPublic = (secretKey: Uint8Array) => pack(Point.BASE.multiply(num(secretKey)))

export function signPacked(secretKey: Uint8Array, msg: Uint8Array, aux: Uint8Array = crypto.getRandomValues(new Uint8Array(32))) {
  const d = num(secretKey)
  if (d <= 0n || d >= N) throw new Error("P-521: invalid secret key")
  const pubkey = packedPublic(secretKey)
  const mask = expand("schnorr/aux", aux)
  const t = bytes(d).map((x, i) => x ^ mask[i])
  const k = mod(num(expand("schnorr/nonce", t, pubkey, msg)), N)
  if (k === 0n) throw new Error("P-521: zero nonce")
  const r = pack(Point.BASE.multiply(k))
  const e = mod(num(expand("schnorr/challenge", r, pubkey, msg)), N)
  const sig = concatBytes(r, bytes(mod(k + e * d, N)))
  if (!verifyPacked(pubkey, sig, msg)) throw new Error("P-521: signature self-check failed")
  return sig
}

export function verifyPacked(pubkey: Uint8Array, sig: Uint8Array, msg: Uint8Array) {
  if (sig.length !== 2 * SIZE) return false
  const point = unpack(pubkey)
  const R = unpack(sig.subarray(0, SIZE))
  const s = num(sig.subarray(SIZE))
  if (!point || !R || s >= N) return false
  const e = mod(num(expand("schnorr/challenge", sig.subarray(0, SIZE), pubkey, msg)), N)
  return Point.BASE.multiplyUnsafe(s).equals(R.add(point.multiplyUnsafe(e)))
}

/** A secret key from seed material, as the reference's generate_key: (wide hash mod (n − 1)) + 1 */
export const secretFrom = (seed: Uint8Array) =>
  bytes(mod(num(concatBytes(sha512(concatBytes(Uint8Array.of(0), seed)), sha512(concatBytes(Uint8Array.of(1), seed)))), N - 1n) + 1n)

// Unhardened child keys, like BIP 32 on P-521: child = parent + t·G, so the account public key (compressed, 67 bytes)
// and a chain code derive every address's key without the secret one.
const tweak = (chainCode: Uint8Array, parent: Uint8Array, change: number, index: number) =>
  wideScalar(tagged("Gorilla/P521/child", chainCode, parent, bytes(BigInt(change), 4), bytes(BigInt(index), 4)), tagged("Gorilla/P521/child", Uint8Array.of(1), chainCode, parent))

/** The account public key (compressed SEC1, 67 bytes) of an account secret key. */
export const accountPublic = (secretKey: Uint8Array) => Point.BASE.multiply(num(secretKey)).toBytes(true)

const childPoint = (accountKey: Uint8Array, chainCode: Uint8Array, change: number, index: number) =>
  Point.fromBytes(accountKey).add(Point.BASE.multiply(tweak(chainCode, accountKey, change, index)))
/** x-only, for `sign`/`verify` */
export const childPublic = (...at: Parameters<typeof childPoint>) => bytes(childPoint(...at).toAffine().x)
/** packed, for `signPacked`/`verifyPacked` */
export const childPacked = (...at: Parameters<typeof childPoint>) => pack(childPoint(...at))

export const childSecret = (secretKey: Uint8Array, chainCode: Uint8Array, change: number, index: number) =>
  bytes(mod(num(secretKey) + tweak(chainCode, accountPublic(secretKey), change, index), N))
