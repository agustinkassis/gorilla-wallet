// SHRINCS port vs the reference: SHRINCSNET's verify vectors (src/test/data/shrincs_vectors.json) and keygen/sign
// vectors made with the reference implementation (test_framework/crypto/shrincs.py, same seeds and messages).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js"
import { Transaction } from "@scure/btc-signer"
import { HDKey } from "@scure/bip32"
import { keygen, publicKeyOf, sign, signatureParts, signatureSize, verify, type Structure } from "@/lib/shrincs"
import * as p521 from "@/lib/p521"
import { SHRINCS_STRUCTURE, p2mrAt, p2mrSighash, p521AccountSecret, readP2mrWitness, sighashTx, verifyP2mrWitness, type P2mrKeys } from "@/lib/p2mr"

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

  // P-521 Schnorr: SHRINCSNET's vectors, signing, and unhardened child keys
  const p521Vectors = json("p521_schnorr.json") as { pubkey: string; msg: string; sig: string; valid: boolean; comment: string }[]
  for (const v of p521Vectors) assert.equal(p521.verify(hexToBytes(v.pubkey), hexToBytes(v.sig), hexToBytes(v.msg)), v.valid, `P-521 ${v.comment}`)
  const seed = new Uint8Array(32).fill(9)
  const account = HDKey.fromMasterSeed(seed).derive("m/84'/1'/0'")
  const secret = p521AccountSecret(seed, "m/84'/1'/0'")
  for (const [change, index] of [[0, 0], [1, 7]]) {
    const child = p521.childSecret(secret, account.chainCode!, change, index)
    const pub = p521.childPublic(p521.accountPublic(secret), account.chainCode!, change, index)
    assert.equal(bytesToHex(p521.xonly(child)), bytesToHex(pub), "P-521 child key")
    const msg = new Uint8Array(32).fill(change + index)
    assert.ok(p521.verify(pub, p521.sign(child, msg), msg))
  }

  // P2MR spends from SHRINCSNET's p2mr_script_vectors.json: our signature message checks their signatures
  const spends = json("p2mr_spends.json") as { comment: string; tx: string; prevout: string }[]
  const kinds = new Set<string>()
  for (const v of spends) {
    const tx = Transaction.fromRaw(hexToBytes(v.tx), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true })
    const prev = hexToBytes(v.prevout)
    const spent = [{ amount: new DataView(prev.buffer).getBigUint64(0, true), script: prev.slice(9) }]
    const w = readP2mrWitness(tx.getInput(0).finalScriptWitness)
    assert.ok(w && w.kind !== "unknown", `P2MR vector read: ${v.comment}`)
    assert.equal(bytesToHex(w.scriptPubKey), bytesToHex(spent[0].script), `P2MR vector root: ${v.comment}`)
    const msg = p2mrSighash(sighashTx(tx), 0, spent, w)
    const ok = verifyP2mrWitness(w, msg)
    assert.ok(Object.values(ok).some((x) => x !== undefined) && Object.values(ok).every((x) => x !== false), `P2MR vector: ${v.comment} (${w.kind})`)
    kinds.add(w.kind)
  }

  // tapscript leaves: key_version 0 matches scure's BIP 342 message; addresses of both schemes are stable
  const keys: P2mrKeys = { scheme: "tapscript", shrincs: (signVectors[0].pubkey) }
  const tree = p2mrAt(keys, account.publicExtendedKey, 0, 3)
  const tx = new Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true })
  tx.addInput({ txid: "11".repeat(32), index: 1, sequence: 0xfffffffd, witnessUtxo: { script: tree.script, amount: 5000n } })
  tx.addOutput({ script: tree.script, amount: 4000n })
  assert.equal(bytesToHex(p2mrSighash(sighashTx(tx), 0, [{ script: tree.script, amount: 5000n }], tree.ecc)), bytesToHex(tx.preimageWitnessV1(0, [tree.script], 0, [5000n], -1, tree.ecc.script, 0xc0)))
  const waystone = p2mrAt({ scheme: "waystone", shrincs: keys.shrincs, p521: bytesToHex(p521.accountPublic(secret)) }, account.publicExtendedKey, 0, 3)
  assert.notEqual(bytesToHex(waystone.script), bytesToHex(tree.script))
  assert.equal(waystone.ecc.control[0], 0xc5)
  assert.equal(waystone.ecc.script.length, 68)
  assert.equal(bytesToHex(waystone.pqc.script), `4c7303${keys.shrincs}${bytesToHex(waystone.ecc.script.slice(1, 67))}ac`)
  assert.equal(waystone.pqc.control[0], 0xc3)

  return { verify: verifyVectors.length, sign: signVectors.reduce((n, v) => n + v.sigs.length, 0), p521: p521Vectors.length, spends: spends.length, kinds: [...kinds].sort().join(" ") }
}


if (import.meta.url === `file://${process.argv[1]}`) {
  const t = Date.now()
  console.log(checkShrincs(), `${Date.now() - t} ms`)
}
