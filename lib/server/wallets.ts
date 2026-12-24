import "server-only"
import { randomUUID } from "node:crypto"
import { HDKey } from "@scure/bip32"
import { bytesToHex } from "@noble/hashes/utils.js"
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39"
import { wordlist } from "@scure/bip39/wordlists/english.js"
import { CHAINS, CHAIN_IDS, FAMILIES, familyPath, type Family } from "@/lib/chains"
import { config } from "@/lib/server/config"
import { accountDescriptors } from "@/lib/descriptors"
import { db } from "@/lib/server/db"
import { isLocked, seal, unseal } from "@/lib/server/secret"
import { DERIVATION_PATH, parseAccountKey, type Account, type WalletInfo, type WalletKind } from "@/lib/wallet"
import { LEAF_VERSION, p521AccountSecret, shrincsSeed, SHRINCS_STRUCTURE, P2MR_SCHEMES, usesP521, type P2mrKeys, type P2mrScheme } from "@/lib/p2mr"
import { accountPublic } from "@/lib/p521"
import { keygen } from "@/lib/shrincs"

export const ENV_WALLET_ID = "env"

export class WalletError extends Error {}
export class WatchOnlyError extends WalletError {
  constructor() {
    super("This is a watch-only wallet: it has no keys to sign with")
  }
}

const normalizeMnemonic = (m: string) => m.trim().toLowerCase().split(/\s+/).join(" ")
const FAMILY_IDS = Object.keys(FAMILIES) as Family[]
/** Families every wallet gets on its own. SHRINCSNET waits until the user picks its P2MR leaves (see enableShrincs). */
const AUTO_FAMILIES: Family[] = FAMILY_IDS.filter((f) => f !== "shrincs")
const DEFAULT_PATH: Record<Family, string> = { main: "m/84'/0'/0'", test: "m/84'/1'/0'", regtest: "m/84'/1'/0'", shrincs: "m/84'/1'/0'" }

/** The BIP 39 seed and its BIP 32 master key: SHRINCS and P-521 secrets come from the seed itself (see lib/p2mr). */
type Root = { seed: Uint8Array; master: HDKey }
const rootOf = (mnemonic: string, passphrase: string): Root => {
  const seed = mnemonicToSeedSync(mnemonic, passphrase)
  return { seed, master: HDKey.fromMasterSeed(seed) }
}
/** P2MR public keys of a SHRINCSNET account (SHRINCS keygen: about half a second). */
function p2mrKeys(seed: Uint8Array, path: string, scheme: P2mrScheme): P2mrKeys {
  const shrincs = bytesToHex(keygen(shrincsSeed(seed, path, scheme), SHRINCS_STRUCTURE).publicKey)
  return usesP521(scheme) ? { scheme, shrincs, p521: bytesToHex(accountPublic(p521AccountSecret(seed, path))) } : { scheme, shrincs }
}
/** An account's row: SHRINCSNET's also carries its P2MR keys, as JSON. */
function accountAt({ seed, master }: Root, path: string, family: Family, scheme: P2mrScheme) {
  const account = master.derive(path)
  return { family, xpub: account.publicExtendedKey, path, fingerprint: master.fingerprint, ...(family === "shrincs" && { p2mr: JSON.stringify({ ...p2mrKeys(seed, path, scheme), leaf: LEAF_VERSION }) }) }
}
/** Accounts for `families`, from one account path on `pathFamily` (the coin type follows each family). */
const accountsFor = (root: Root, path: string, pathFamily: Family, families = AUTO_FAMILIES, scheme: P2mrScheme = "tapscript") =>
  families.map((family) => accountAt(root, family === pathFamily ? path : familyPath(path, family), family, scheme))

// The .env seed (optional). Derived once; never written to the database.
let envCache: (Root & { accounts: ReturnType<typeof accountsFor> }) | null | undefined
function envSeed() {
  if (envCache !== undefined) return envCache
  const mnemonic = config.seedPhrase && normalizeMnemonic(config.seedPhrase)
  const root = mnemonic && validateMnemonic(mnemonic, wordlist) ? rootOf(mnemonic, "") : null
  envCache = root ? { ...root, accounts: accountsFor(root, config.derivationPath, "main") } : null
  return envCache
}

const listeners = new Set<() => void>()
/** Notified when wallets are added, renamed or removed (the stream re-sends the list, sync restarts). */
export const onWalletsChange = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const changed = () => listeners.forEach((l) => l())

type Row = { id: string; name: string; kind: string; encSeed: string | null; passphrase: boolean }
type Accounts = Partial<Record<Family, Account>>
// A watch-only Bitcoin key can't derive its testnet account (m/84'/1'/0' is hardened), so testnets watch the same
// keys, tb1-encoded. Never the other way: real coins would land on a testnet path other wallets don't scan.
const mainKeyOnTestnets = (w: Row, accounts: Accounts) => w.kind === "watch" && !!accounts.main && !accounts.test
const info = (w: Row, accounts: Accounts): WalletInfo => ({
  id: w.id,
  name: w.name,
  kind: w.kind as WalletKind,
  accounts: mainKeyOnTestnets(w, accounts) ? { ...accounts, test: accounts.main } : accounts,
  ...(mainKeyOnTestnets(w, accounts) && { mainKeyOnTestnets: true }),
  watchOnly: w.kind === "watch",
  needsPassword: w.kind === "seed" && isLocked(w.encSeed!),
  passphrase: w.passphrase,
})

async function loadAccounts() {
  const byWallet = new Map<string, Accounts>()
  for (const { walletId, family, xpub, path, fingerprint, p2mr, shrincsUsed } of await db.walletAccount.findMany()) {
    if (!byWallet.has(walletId)) byWallet.set(walletId, {})
    const keys = p2mr ? (JSON.parse(p2mr) as P2mrKeys & { leaf?: number }) : undefined
    // made for SHRINCSNET's previous rules (or a scheme that's gone): coins sent to those leaves can be taken by anyone,
    // so there's no account until the wallet picks again (enableShrincs)
    if (keys && (keys.leaf !== LEAF_VERSION || !Object.hasOwn(P2MR_SCHEMES, keys.scheme))) continue
    byWallet.get(walletId)![family as Family] = { xpub, path, fingerprint, ...(keys && { p2mr: keys, shrincsUsed }) }
  }
  return byWallet
}

/** Keep the env wallet in step with .env; if its seed changed, drop the old seed's cached data. */
async function syncEnvWallet() {
  const env = envSeed()
  if (!env) return
  const have = await db.walletAccount.findMany({ where: { walletId: ENV_WALLET_ID } })
  const want = (f: string) => env.accounts.find((a) => a.family === f)
  // the SHRINCSNET account, once enabled, is kept: its P2MR leaves were the user's choice (and it counts SHRINCS signatures)
  const auto = have.filter((a) => a.family !== "shrincs")
  if (auto.length === env.accounts.length && auto.every((a) => a.xpub === want(a.family)?.xpub && a.path === want(a.family)?.path)) return
  const reseeded = have.some((a) => a.xpub !== env.master.derive(a.path).publicExtendedKey)
  if (reseeded) await wipeCache(ENV_WALLET_ID)
  await db.$transaction([
    db.wallet.upsert({ where: { id: ENV_WALLET_ID }, create: { id: ENV_WALLET_ID, name: "Default wallet", kind: "env" }, update: {} }),
    db.walletAccount.deleteMany({ where: { walletId: ENV_WALLET_ID, ...(!reseeded && { family: { not: "shrincs" } }) } }),
    db.walletAccount.createMany({ data: env.accounts.map((a) => ({ walletId: ENV_WALLET_ID, ...a })) }),
  ])
}

/** A family's cached chain data: its addresses changed (a SHRINCSNET wallet of the previous rules picking again). */
const wipeFamily = (walletId: string, family: Family) => {
  const chain = { in: CHAIN_IDS.filter((c) => CHAINS[c].family === family) }
  return db.$transaction([
    db.address.deleteMany({ where: { walletId, family } }),
    db.addressState.deleteMany({ where: { walletId, chain } }),
    db.utxo.deleteMany({ where: { walletId, chain } }),
    db.tx.deleteMany({ where: { walletId, chain } }),
    db.receiveCursor.deleteMany({ where: { walletId, family } }),
  ])
}
const wipeCache = (walletId: string) =>
  db.$transaction([
    db.address.deleteMany({ where: { walletId } }),
    db.addressState.deleteMany({ where: { walletId } }),
    db.utxo.deleteMany({ where: { walletId } }),
    db.tx.deleteMany({ where: { walletId } }),
    db.receiveCursor.deleteMany({ where: { walletId } }),
  ])

/** A software wallet's missing family accounts, derived from its seed (unsealed with `password` for this call only). */
async function addMissingAccounts(w: Row, accounts: Accounts, password: string, families = AUTO_FAMILIES, scheme?: P2mrScheme) {
  const [refFamily, ref] = (Object.entries(accounts)[0] ?? ["main", { path: DEFAULT_PATH.main }]) as [Family, Pick<Account, "path">]
  const missing = families.filter((f) => !accounts[f])
  if (!missing.length) return
  const { mnemonic, passphrase } = JSON.parse(await unseal(w.encSeed!, password)) as { mnemonic: string; passphrase: string }
  const data = accountsFor(rootOf(mnemonic, passphrase), ref.path, refFamily, missing, scheme).map((a) => ({ walletId: w.id, ...a }))
  // upsert: a SHRINCSNET row of the previous rules is replaced; its SHRINCS counter (shrincsUsed) stays, though the key is new: skipping keys is safe
  await db.$transaction(data.map((a) => db.walletAccount.upsert({ where: { walletId_family: { walletId: w.id, family: a.family } }, create: a, update: a })))
}

/**
 * All usable wallets (the env wallet only while .env has a valid seed), oldest first. Passwordless software wallets
 * get their missing family accounts on the way (wallets created before testnets existed).
 */
export async function listWallets(): Promise<WalletInfo[]> {
  await syncEnvWallet()
  const [rows, accounts] = await Promise.all([db.wallet.findMany({ orderBy: { createdAt: "asc" } }), loadAccounts()])
  const open = rows.filter((w) => w.kind === "seed" && !isLocked(w.encSeed!) && AUTO_FAMILIES.some((f) => !accounts.get(w.id)?.[f]))
  if (open.length) {
    for (const w of open) await addMissingAccounts(w, accounts.get(w.id) ?? {}, "")
    return listWallets()
  }
  return rows.filter((r) => r.kind !== "env" || envSeed()).map((r) => info(r, accounts.get(r.id) ?? {}))
}

export async function getWallet(id: unknown): Promise<WalletInfo> {
  const w = typeof id === "string" ? (await listWallets()).find((x) => x.id === id) : undefined
  if (!w) throw new WalletError("Unknown wallet")
  return w
}

function checkName(name: unknown) {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 40) throw new WalletError("Give the wallet a name (up to 40 characters)")
  return name.trim()
}
function checkPath(path: unknown, family: Family) {
  const p = typeof path === "string" && path.trim() ? path.trim() : DEFAULT_PATH[family]
  if (!DERIVATION_PATH.test(p)) throw new WalletError("Invalid derivation path")
  return p
}
function checkFamily(f: unknown): Family {
  if (f === undefined) return "main"
  if (!FAMILY_IDS.includes(f as Family)) throw new WalletError("Unknown network family")
  return f as Family
}

/**
 * New software wallet from recovery words (generated in the app or imported), with an account on every family.
 * `path` is the account on `family` (the network selected while adding it); the others follow its coin type.
 * The seed is sealed with `password`, if any.
 */
export async function createSeedWallet(o: { name: unknown; mnemonic: unknown; passphrase?: unknown; path?: unknown; password?: unknown; family?: unknown }) {
  const name = checkName(o.name)
  const mnemonic = typeof o.mnemonic === "string" ? normalizeMnemonic(o.mnemonic) : ""
  if (!validateMnemonic(mnemonic, wordlist)) throw new WalletError("Invalid recovery words (BIP39 English, 12–24 words)")
  const passphrase = typeof o.passphrase === "string" ? o.passphrase : ""
  const family = checkFamily(o.family)
  const path = checkPath(o.path, family)
  const password = o.password ?? ""
  if (typeof password !== "string" || (password && password.length < 8)) throw new WalletError("Wallet password must be at least 8 characters, or none")
  const id = randomUUID()
  const accounts = accountsFor(rootOf(mnemonic, passphrase), path, family)
  await db.$transaction([
    db.wallet.create({
      data: { id, name, kind: "seed", passphrase: !!passphrase, encSeed: await seal(JSON.stringify({ mnemonic, passphrase }), password) },
    }),
    db.walletAccount.createMany({ data: accounts.map((a) => ({ walletId: id, ...a })) }),
  ])
  changed()
  return getWallet(id)
}

/**
 * Enable a password-protected software wallet on the families it lacks (wallets created before testnets existed).
 * SHRINCSNET (`family` "shrincs") is enabled on its own, with the P2MR leaves the user picked (`p2mr`).
 */
export async function unlockAccounts(id: unknown, password: unknown, family?: unknown, p2mr?: unknown) {
  const w = await getWallet(id)
  if (family === "shrincs") return enableShrincs(w, password, p2mr)
  if (w.kind !== "seed") throw new WalletError("Only software wallets derive more accounts: import a tpub/vpub as a watch-only wallet instead")
  if (typeof password !== "string") throw new WalletError("Enter the wallet password")
  await addMissingAccounts((await db.wallet.findUniqueOrThrow({ where: { id: w.id } })) as Row, w.accounts, password)
  changed()
  return getWallet(w.id)
}

/** A wallet's SHRINCSNET account, with the P2MR leaves the user chose: fixed for good, its addresses depend on it. */
async function enableShrincs(w: WalletInfo, password: unknown, p2mr: unknown) {
  if (typeof p2mr !== "string" || !Object.hasOwn(P2MR_SCHEMES, p2mr)) throw new WalletError(`Unknown P2MR scheme: choose ${Object.keys(P2MR_SCHEMES).join(", ")}`)
  const scheme = p2mr as P2mrScheme
  if (w.accounts.shrincs) return w
  await wipeFamily(w.id, "shrincs") // nothing, unless the previous rules' addresses were cached
  if (w.kind === "env") {
    const env = envSeed()!
    const [account] = accountsFor(env, config.derivationPath, "main", ["shrincs"], scheme)
    const data = { walletId: w.id, ...account }
    await db.walletAccount.upsert({ where: { walletId_family: { walletId: w.id, family: "shrincs" } }, create: data, update: data })
  } else if (w.kind === "seed") {
    if (typeof password !== "string") throw new WalletError("Enter the wallet password")
    await addMissingAccounts((await db.wallet.findUniqueOrThrow({ where: { id: w.id } })) as Row, w.accounts, password, ["shrincs"], scheme)
  } else throw new WalletError("Only wallets with recovery words derive a SHRINCSNET account")
  changed()
  return getWallet(w.id)
}

/** Watch-only wallet from an account xpub/zpub (mainnet) or tpub/vpub (testnets). Fingerprint optional (external signers). */
export async function importWatchWallet(o: { name: unknown; xpub: unknown; path?: unknown; fingerprint?: unknown; family?: unknown }) {
  const name = checkName(o.name)
  let key: ReturnType<typeof parseAccountKey>
  try {
    key = parseAccountKey(String(o.xpub ?? ""))
  } catch (e) {
    throw new WalletError((e as Error).message)
  }
  const family = o.family === undefined ? key.family : checkFamily(o.family)
  if (family !== key.family && !(family === "regtest" && key.family === "test")) throw new WalletError("Extended public key does not match the network family")
  // typed fields win over the key's origin; without either the wallet still works, the fingerprint can be added later
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined)
  const fp = checkFingerprint(text(o.fingerprint) ?? key.fingerprint)
  const id = randomUUID()
  await db.$transaction([
    db.wallet.create({ data: { id, name, kind: "watch" } }),
    db.walletAccount.create({
      data: { walletId: id, family, xpub: key.xpub, path: checkPath(text(o.path) ?? key.path, family), fingerprint: fp },
    }),
  ])
  changed()
  return getWallet(id)
}

function checkFingerprint(fp: string | undefined) {
  if (fp === undefined) return 0
  if (!/^[0-9a-fA-F]{8}$/.test(fp)) throw new WalletError("Master fingerprint is 8 hex characters")
  return parseInt(fp, 16)
}

/** Watch-only wallets: set the master fingerprint afterwards (PSBTs need it for hardware wallets to sign). */
export async function setFingerprint(id: unknown, fingerprint: unknown) {
  const w = await getWallet(id)
  if (w.kind !== "watch") throw new WalletError("Only watch-only wallets take a fingerprint: the others know theirs")
  const fp = checkFingerprint(typeof fingerprint === "string" ? fingerprint.trim() : "")
  await db.walletAccount.updateMany({ where: { walletId: w.id }, data: { fingerprint: fp } })
  changed()
}

export async function renameWallet(id: unknown, name: unknown) {
  const w = await getWallet(id)
  await db.wallet.update({ where: { id: w.id }, data: { name: checkName(name) } })
  changed()
}

/** Remove a wallet and everything cached for it. The env wallet is managed by .env. */
export async function deleteWallet(id: unknown) {
  const w = await getWallet(id)
  if (w.kind === "env") throw new WalletError("The default wallet comes from .env: remove SEED_PHRASE there instead")
  await wipeCache(w.id)
  await db.$transaction([
    db.label.deleteMany({ where: { walletId: w.id } }),
    db.walletAccount.deleteMany({ where: { walletId: w.id } }),
    db.wallet.delete({ where: { id: w.id } }),
  ])
  changed()
}

/**
 * Keys for signing on `family`. env: from .env; seed: decrypted with the wallet password (if it has one), in memory
 * for this call only; watch: refused.
 */
export async function signingAccount(id: unknown, family: Family, password?: unknown) {
  const w = await getWallet(id)
  if (w.kind === "watch") throw new WatchOnlyError()
  const account = w.accounts[family]
  if (!account) throw new WalletError(`This wallet isn't enabled on ${FAMILIES[family].label} yet`)
  let root: Root
  if (w.kind === "env") root = envSeed()!
  else {
    const pw = typeof password === "string" ? password : ""
    if (w.needsPassword && !pw) throw new WalletError("Enter the wallet password to sign")
    const row = await db.wallet.findUniqueOrThrow({ where: { id: w.id } })
    const { mnemonic, passphrase } = JSON.parse(await unseal(row.encSeed!, pw)) as { mnemonic: string; passphrase: string }
    root = rootOf(mnemonic, passphrase)
  }
  const acct = root.master.derive(account.path)
  return {
    fingerprint: account.fingerprint,
    accountPath: account.path,
    keyFor: (change: number, index: number) => {
      const k = acct.deriveChild(change).deriveChild(index)
      return { privateKey: k.privateKey!, publicKey: k.publicKey! }
    },
    ...(account.p2mr && {
      p2mr: {
        keys: account.p2mr,
        xpub: account.xpub,
        chainCode: acct.chainCode!,
        /** SHRINCS secret key (regenerated: about half a second) */
        shrincsSecret: () => keygen(shrincsSeed(root.seed, account.path, account.p2mr!.scheme), SHRINCS_STRUCTURE).secretKey,
        p521Secret: () => p521AccountSecret(root.seed, account.path),
      },
    }),
  }
}

/**
 * Reserve `n` SHRINCS stateful counters of a wallet's SHRINCSNET account, at least `floor` (counters its spends on the
 * chain already used: a restored seed starts over in a fresh database). Committed before any signature is made.
 */
export async function reserveShrincs(walletId: string, n: number, floor: number) {
  const where = { walletId_family: { walletId, family: "shrincs" } }
  const start = await db.$transaction(async (tx) => {
    // the write takes SQLite's lock before the read: two signers can't get the same counters
    const row = await tx.walletAccount.update({ where, data: { shrincsUsed: { increment: 0 } } })
    const start = Math.max(row.shrincsUsed, floor)
    await tx.walletAccount.update({ where, data: { shrincsUsed: start + n } })
    return start
  })
  changed()
  return start
}

/** Recovery material is only returned by an explicit export call, never by wallet metadata. */
export async function exportSeed(id: unknown, password?: unknown, includePassphrase = false): Promise<{ mnemonic: string; passphrase?: string }> {
  const wallet = await getWallet(id)
  if (wallet.kind === "watch") throw new WalletError("Watch-only wallets have no recovery words to export")
  let secret: { mnemonic: string; passphrase: string }
  if (wallet.kind === "env") {
    if (!config.seedPhrase) throw new WalletError("No environment seed configured")
    secret = { mnemonic: normalizeMnemonic(config.seedPhrase), passphrase: "" }
  } else {
    const pw = typeof password === "string" ? password : ""
    if (wallet.needsPassword && !pw) throw new WalletError("Enter the wallet password to export recovery words")
    const row = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })
    if (!row.encSeed) throw new WalletError("Wallet has no recovery words")
    secret = JSON.parse(await unseal(row.encSeed, pw))
  }
  return { mnemonic: secret.mnemonic, ...(includePassphrase ? { passphrase: secret.passphrase } : {}) }
}

export async function exportDescriptors(id: unknown, family: Family) {
  const wallet = await getWallet(id)
  const account = wallet.accounts[family]
  if (!account) throw new WalletError(`This wallet isn't enabled on ${FAMILIES[family].label} yet`)
  if (account.p2mr) throw new WalletError("P2MR accounts have no output descriptor other wallets read yet")
  return accountDescriptors(account, family)
}
