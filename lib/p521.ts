// Schnorr signatures over NIST P-521, as SHRINCSNET's ECC leaf version (0xc4) checks them: BIP 340 carried over, with
// SHA-512 tagged hashes and 66-byte big-endian numbers (doc/p2mr-pqc.md, test_framework/crypto/p521.py). Checked
// against SHRINCSNET's p521_schnorr_vectors.json in scripts/check-shrincs.ts.
import { p521 } from "@noble/curves/nist.js"
import { sha512 } from "@noble/hashes/sha2.js"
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

/** A secret key from seed material, as the reference's generate_key: (wide hash mod (n − 1)) + 1 */
export const secretFrom = (seed: Uint8Array) =>
  bytes(mod(num(concatBytes(sha512(concatBytes(Uint8Array.of(0), seed)), sha512(concatBytes(Uint8Array.of(1), seed)))), N - 1n) + 1n)

// Unhardened child keys, like BIP 32 on P-521: child = parent + t·G, so the account public key (compressed, 67 bytes)
// and a chain code derive every address's key without the secret one.
const tweak = (chainCode: Uint8Array, parent: Uint8Array, change: number, index: number) =>
  wideScalar(tagged("Gorilla/P521/child", chainCode, parent, bytes(BigInt(change), 4), bytes(BigInt(index), 4)), tagged("Gorilla/P521/child", Uint8Array.of(1), chainCode, parent))

/** The account public key (compressed SEC1, 67 bytes) of an account secret key. */
export const accountPublic = (secretKey: Uint8Array) => Point.BASE.multiply(num(secretKey)).toBytes(true)

export const childPublic = (accountKey: Uint8Array, chainCode: Uint8Array, change: number, index: number) =>
  bytes(Point.fromBytes(accountKey).add(Point.BASE.multiply(tweak(chainCode, accountKey, change, index))).toAffine().x)

export const childSecret = (secretKey: Uint8Array, chainCode: Uint8Array, change: number, index: number) =>
  bytes(mod(num(secretKey) + tweak(chainCode, accountPublic(secretKey), change, index), N))
