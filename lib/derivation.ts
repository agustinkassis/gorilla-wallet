// How an address is made, with every value in between: for the "How your addresses are made" page. Same results as
// deriveAddress (lib/wallet), one step at a time; scripts/check.ts compares both.
import { HDKey } from "@scure/bip32"
import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeedSync } from "@scure/bip39"
import { bech32, bech32m, createBase58check } from "@scure/base"
import { ripemd160 } from "@noble/hashes/legacy.js"
import { hmac } from "@noble/hashes/hmac.js"
import { sha256, sha512 } from "@noble/hashes/sha2.js"
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import { networkOf, type Family } from "@/lib/chains"
import { eccKeysAt, p2mrTree } from "@/lib/p2mr"
import { displayXpub, type Account } from "@/lib/wallet"

/** A published BIP 39 test vector (16 bytes of 0x7f), never a wallet's own words: the page has no access to those. */
export const EXAMPLE_ENTROPY = new Uint8Array(16).fill(0x7f)

/** Words → seed → master key of the example, and each word's 11 bits (the last ones are the checksum). */
export function exampleSeed(wordlist: string[]) {
  const mnemonic = entropyToMnemonic(EXAMPLE_ENTROPY, wordlist)
  const words = mnemonic.split(" ").map((word) => {
    const index = wordlist.indexOf(word)
    return { word, index, bits: index.toString(2).padStart(11, "0") }
  })
  const seed = mnemonicToSeedSync(mnemonic)
  const master = HDKey.fromMasterSeed(seed)
  return { words, checksumBits: (mnemonicToEntropy(mnemonic, wordlist).length * 8) / 32, seed, key: master.privateKey!, chainCode: master.chainCode!, fingerprint: master.fingerprint }
}

export const SEED_ROUNDS = 2048
/** BIP 39's PBKDF2 (no passphrase) with every round kept: its output, and the XOR of all outputs so far. The last mix is the seed. */
export function seedRounds(mnemonic: string) {
  const key = utf8ToBytes(mnemonic)
  const salt = concatBytes(utf8ToBytes("mnemonic"), Uint8Array.of(0, 0, 0, 1))
  const rounds: { output: Uint8Array; mix: Uint8Array }[] = []
  for (let i = 0; i < SEED_ROUNDS; i++) {
    const before = rounds[i - 1]
    const output = hmac(sha512, key, before?.output ?? salt)
    rounds.push({ output, mix: before ? output.map((b, j) => b ^ before.mix[j]) : output })
  }
  return { salt, rounds }
}

/** The 78 bytes inside an account's extended public key, as other wallets show it (xpub, or tpub on testnets) */
export const xpubBytes = (xpub: string, family: Family) => createBase58check(sha256).decode(displayXpub(xpub, family))

export type PathLevel = { segment: string; name: string; meaning: string }
/** What each level of an account path means. Anything but m/purpose'/coin'/account' only gets numbered. */
export function pathLevels(path: string): PathLevel[] {
  const segments = path.split("/").slice(1)
  if (segments.length !== 3 || !segments.every((s) => s.endsWith("'"))) return segments.map((segment, i) => ({ segment, name: `Level ${i + 1}`, meaning: "A custom step of this wallet's path" }))
  const [purpose, coin, account] = segments.map((s) => parseInt(s, 10))
  const PURPOSES: Record<number, string> = { 44: "Legacy addresses (BIP 44)", 49: "SegWit inside P2SH (BIP 49)", 84: "Native SegWit addresses (BIP 84)", 86: "Taproot addresses (BIP 86)" }
  return [
    { segment: segments[0], name: "Purpose", meaning: PURPOSES[purpose] ?? "A custom purpose" },
    { segment: segments[1], name: "Coin", meaning: coin === 0 ? "Bitcoin, and the forks that share its keys" : coin === 1 ? "Every test network" : `Coin type ${coin} (SLIP 44)` },
    { segment: segments[2], name: "Account", meaning: account === 0 ? "Your first account" : `Account number ${account + 1}` },
  ]
}

/** Address (change, index) of an account, from its xpub: the keys, what they're hashed into, and the text you share. */
export function traceAddress(account: Pick<Account, "xpub" | "p2mr">, family: Family, change: 0 | 1, index: number) {
  const publicKey = HDKey.fromExtendedKey(account.xpub).deriveChild(change).deriveChild(index).publicKey!
  const ecc = account.p2mr && eccKeysAt(account.p2mr, account.xpub, change, index)
  const tree = account.p2mr && p2mrTree(account.p2mr, ecc!)
  const sha = sha256(publicKey)
  /** what the address says on chain: HASH160 of the key (P2WPKH, witness v0) or the Merkle root (P2MR, v2) */
  const program = tree ? tree.script.slice(2) : ripemd160(sha)
  const version = tree ? 2 : 0
  const hrp = networkOf(family).bech32
  const address = version ? bech32m.encode(hrp, [version, ...bech32m.toWords(program)]) : bech32.encode(hrp, [version, ...bech32.toWords(program)])
  const data = address.slice(hrp.length + 1)
  return {
    publicKey,
    ecc,
    tree,
    sha,
    program,
    version,
    script: concatBytes(Uint8Array.of(version && 0x50 + version, program.length), program),
    address,
    /** the address's parts, end to end */
    parts: { hrp, separator: "1", version: data[0], program: data.slice(1, -6), checksum: data.slice(-6) },
  }
}
export type AddressTrace = ReturnType<typeof traceAddress>
