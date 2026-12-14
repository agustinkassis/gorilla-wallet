// SHRINCS port vs the reference: SHRINCSNET's verify vectors (src/test/data/shrincs_vectors.json) and keygen/sign
// vectors made with the reference implementation (test_framework/crypto/shrincs.py, same seeds and messages).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js"
import { Transaction } from "@scure/btc-signer"
import { HDKey } from "@scure/bip32"
import { keygen, publicKeyOf, sign, signatureSize, verify, type Structure } from "@/lib/shrincs"
import * as p521 from "@/lib/p521"
import { p2mrAt, p2mrSighash, p521AccountSecret, type Leaf, type P2mrKeys } from "@/lib/p2mr"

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
      assert.ok(verify(hexToBytes(s.msg), sig, hexToBytes(s.ctx), publicKey))
    }
  }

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
  for (const v of spends) {
    const tx = Transaction.fromRaw(hexToBytes(v.tx), { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true })
    const prev = hexToBytes(v.prevout)
    const spent = [{ amount: new DataView(prev.buffer).getBigUint64(0, true), script: prev.slice(9) }]
    const [sig, script, control] = tx.getInput(0).finalScriptWitness!
    const version = control[0] & 0xfe
    const hashType = version === 0xc2 ? sig[sig.length - 1] : sig.length === 133 ? sig[132] : 0
    const leaf: Leaf = { version, script, keyVersion: version === 0xc2 ? script[1] : 0, hashType }
    const msg = p2mrSighash(unsignedOf(tx), 0, spent, leaf)
    const ok = version === 0xc2 ? verify(msg, sig.slice(0, -1), new Uint8Array(), script.slice(2, 50)) : p521.verify(script.slice(1, 67), sig.slice(0, 132), msg)
    assert.ok(ok, `P2MR vector: ${v.comment}`)
  }

  // tapscript leaves: key_version 0 matches scure's BIP 342 message; addresses of both schemes are stable
  const keys: P2mrKeys = { scheme: "tapscript", shrincs: (signVectors[0].pubkey) }
  const tree = p2mrAt(keys, account.publicExtendedKey, 0, 3)
  const tx = new Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true })
  tx.addInput({ txid: "11".repeat(32), index: 1, sequence: 0xfffffffd, witnessUtxo: { script: tree.script, amount: 5000n } })
  tx.addOutput({ script: tree.script, amount: 4000n })
  assert.equal(bytesToHex(p2mrSighash(unsignedOf(tx), 0, [{ script: tree.script, amount: 5000n }], tree.ecc)), bytesToHex(tx.preimageWitnessV1(0, [tree.script], 0, [5000n], -1, tree.ecc.script, 0xc0)))
  const delving = p2mrAt({ scheme: "delving", shrincs: keys.shrincs, p521: bytesToHex(p521.accountPublic(secret)) }, account.publicExtendedKey, 0, 3)
  assert.notEqual(bytesToHex(delving.script), bytesToHex(tree.script))
  assert.equal(delving.ecc.control[0], 0xc5)
  assert.equal(delving.pqc.control[0], 0xc3)

  return { verify: verifyVectors.length, sign: signVectors.reduce((n, v) => n + v.sigs.length, 0), p521: p521Vectors.length, spends: spends.length }
}

const unsignedOf = (tx: Transaction) => ({
  version: tx.version,
  lockTime: tx.lockTime,
  inputs: Array.from({ length: tx.inputsLength }, (_, i) => ({ txid: tx.getInput(i).txid!, index: tx.getInput(i).index!, sequence: tx.getInput(i).sequence ?? 0xffffffff })),
  outputs: Array.from({ length: tx.outputsLength }, (_, i) => ({ amount: tx.getOutput(i).amount!, script: tx.getOutput(i).script! })),
})

if (import.meta.url === `file://${process.argv[1]}`) {
  const t = Date.now()
  console.log(checkShrincs(), `${Date.now() - t} ms`)
}
