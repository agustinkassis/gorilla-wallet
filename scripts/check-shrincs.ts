// SHRINCS port vs the reference: SHRINCSNET's verify vectors (src/test/data/shrincs_vectors.json) and keygen/sign
// vectors made with the reference implementation (test_framework/crypto/shrincs.py, same seeds and messages).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js"
import { Transaction } from "@scure/btc-signer"
import { HDKey } from "@scure/bip32"
import { keygen, publicKeyOf, sign, signatureParts, signatureSize, verify, type Structure } from "@/lib/shrincs"
import * as p521 from "@/lib/p521"
import { SHRINCS_STRUCTURE, leafHash, p2mrAt, p2mrSighash, p521AccountSecret, readP2mrWitness, sighashTx, verifyP2mrWitness, type P2mrKeys } from "@/lib/p2mr"

const json = (f: string) => JSON.parse(readFileSync(new URL(`./vectors/${f}`, import.meta.url), "utf8"))

export function checkShrincs() {
  const verifyVectors = json("shrincs_verify.json") as { pubkey: string; msg: string; ctx: string; sig: string; valid: boolean; comment: string }[]
  for (const v of verifyVectors) assert.equal(verify(hexToBytes(v.msg), hexToBytes(v.sig), hexToBytes(v.ctx), hexToBytes(v.pubkey)), v.valid, v.comment)

  const signVectors = json("shrincs_sign.json") as { seed: string; structure: Structure; seckey: string; pubkey: string; sigs: { counter: number | null; msg: string; ctx: string; sig: string }[] }[]
  for (const v of signVectors) {
    const { secretKey, publicKey } = keygen(hexToBytes(v.seed), v.structure)
    assert.equal(bytesToHex(secretKey), v.seckey, `keygen ${v.structure}`)
    assert.equal(bytesToHex(publicKey), v.pubkey)
    assert.equal(bytesToHex(publicKeyOf(secretKey)), v.pubkey)
    for (const s of v.sigs) {
      const sig = sign(hexToBytes(s.msg), hexToBytes(s.ctx), secretKey, s.counter)
      assert.equal(bytesToHex(sig), s.sig, `sign ${v.structure} counter ${s.counter}`)
      assert.equal(sig.length, signatureSize(v.structure, s.counter))
      assert.equal(signatureParts(v.structure, s.counter).parts.reduce((n, [, size]) => n + size, 0), sig.length, "signatureParts")
      assert.ok(verify(hexToBytes(s.msg), sig, hexToBytes(s.ctx), publicKey))
    }
  }
  for (const c of [null, ...Array(SHRINCS_STRUCTURE[1] + 2).keys()])
    assert.equal(signatureParts(SHRINCS_STRUCTURE, c).parts.reduce((n, [, size]) => n + size, 0), signatureSize(SHRINCS_STRUCTURE, c), `signatureParts ${c}`)

  // P-521 Schnorr: bip-p521-schnorr's vectors, and unhardened child keys
  const seed = new Uint8Array(32).fill(9)
  const account = HDKey.fromMasterSeed(seed).derive("m/84'/1'/0'")
  const secret = p521AccountSecret(seed, "m/84'/1'/0'")
  const packed = json("p521_packed.json") as { seckey: string; pubkey: string; aux: string; msg: string; sig: string; valid: boolean; comment: string }[]
  for (const v of packed) {
    assert.equal(p521.verifyPacked(hexToBytes(v.pubkey), hexToBytes(v.sig), hexToBytes(v.msg)), v.valid, `P-521 packed ${v.comment}`)
    if (!v.seckey) continue
    assert.equal(bytesToHex(p521.packedPublic(hexToBytes(v.seckey))), v.pubkey)
    assert.equal(bytesToHex(p521.signPacked(hexToBytes(v.seckey), hexToBytes(v.msg), hexToBytes(v.aux))), v.sig, "P-521 packed signature")
  }
  for (const [change, index] of [[0, 0], [0, 1], [1, 7], [1, 8]])
    assert.equal(bytesToHex(p521.packedPublic(p521.childSecret(secret, account.chainCode!, change, index))), bytesToHex(p521.childPacked(p521.accountPublic(secret), account.chainCode!, change, index)), "P-521 packed child key")

  // bip-tapscript-c2's script vectors (hash types this wallet reads), and spends this wallet broadcast on SHRINCSNET, one of each
  // kind: our signature message checks their signatures. Taproot's c2 leaves sign the same message: only the root differs.
  const spends = json("p2mr_spends.json") as { comment: string; tx: string; prevouts: string[]; index: number; witness?: string[]; valid: boolean }[]
  const kinds = new Set<string>()
  for (const v of spends) {
    const tx = Transaction.fromRaw(hexToBytes(v.tx), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true })
    const spent = v.prevouts.map(hexToBytes).map((prev) => ({ amount: new DataView(prev.buffer).getBigUint64(0, true), script: prev.slice(9) }))
    const items = v.witness?.map(hexToBytes) ?? tx.getInput(v.index).finalScriptWitness!
    const p2mr = spent[v.index].script[0] === 0x52
    if (!p2mr) items[items.length - 1][0] |= 1 // Taproot's parity bit, always set in P2MR
    const w = readP2mrWitness(items)
    assert.ok(w && w.kind !== "unknown", `P2MR vector read: ${v.comment}`)
    if (p2mr) assert.equal(bytesToHex(w.scriptPubKey), bytesToHex(spent[v.index].script), `P2MR vector root: ${v.comment}`)
    const ok = verifyP2mrWitness(w, sighashTx(tx), v.index, spent)
    assert.equal(Object.values(ok).some((x) => x !== undefined) && Object.values(ok).every((x) => x !== false), v.valid, `P2MR vector: ${v.comment} (${w.kind})`)
    kinds.add(w.kind)
  }

  // the leaves: key_version 0 matches scure's BIP 342 message; every scheme's scripts
  const keys: P2mrKeys = { scheme: "tapscript", shrincs: (signVectors[0].pubkey) }
  const tree = p2mrAt(keys, account.publicExtendedKey, 0, 3)
  const tx = new Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true })
  tx.addInput({ txid: "11".repeat(32), index: 1, sequence: 0xfffffffd, witnessUtxo: { script: tree.script, amount: 5000n } })
  tx.addOutput({ script: tree.script, amount: 4000n })
  assert.equal(bytesToHex(p2mrSighash(sighashTx(tx), 0, [{ script: tree.script, amount: 5000n }], tree.ecc!)), bytesToHex(tx.preimageWitnessV1(0, [tree.script], 0, [5000n], -1, tree.ecc!.script, 0xc2)))
  const p521Key = bytesToHex(p521.childPacked(p521.accountPublic(secret), account.chainCode!, 0, 3))
  const triple = `20${bytesToHex(tree.ecc!.script.slice(1, 33))}ad42${p521Key}ad30${keys.shrincs}ac`
  const [double, always] = (["double", "always"] as const).map((scheme) => p2mrAt({ scheme, shrincs: keys.shrincs, p521: bytesToHex(p521.accountPublic(secret)) }, account.publicExtendedKey, 0, 3))
  assert.equal(bytesToHex(double.ecc!.script), `20${bytesToHex(tree.ecc!.script.slice(1, 33))}ad42${p521Key}ac`)
  assert.equal(bytesToHex(double.pqc.script), triple)
  assert.equal(bytesToHex(always.pqc.script), triple)
  assert.equal(always.ecc, undefined, "always: no leaf without SHRINCS")
  assert.equal(bytesToHex(always.pqc.control), "c3", "always: the leaf is the root")
  assert.equal(bytesToHex(always.script.slice(2)), bytesToHex(leafHash(always.pqc)))

  return { verify: verifyVectors.length, sign: signVectors.reduce((n, v) => n + v.sigs.length, 0), p521: packed.length, spends: spends.length, kinds: [...kinds].sort().join(" ") }
}


if (import.meta.url === `file://${process.argv[1]}`) {
  const t = Date.now()
  console.log(checkShrincs(), `${Date.now() - t} ms`)
}
