# 🦍 Gorilla Wallet

A self-hosted, multi-wallet Bitcoin wallet with optional Nostr login, coin control, several networks (Bitcoin, the
**Blake2b (XBT)** fork, **eCash (ECX)** with BIP300 drivechains, Testnet4, Testnet3, Signet, SHRINCSNET) and a desktop app for macOS, Windows and Linux.

Keys live only on your server. The browser gets each wallet's xpub (to derive addresses and build unsigned PSBTs)
and asks the backend to sign. It runs with an **empty `.env`**: no login, and only reachable from this machine. Set
`ALLOWED_PUBKEYS` to require a [NIP-98](https://github.com/nostr-protocol/nips/blob/master/98.md) signed request from
one of those Nostr keys on every API call.

## Download

Desktop builds are on the [Releases](https://github.com/agustinkassis/gorilla-wallet/releases) page:

| System | File |
|---|---|
| macOS, Apple silicon (M-series) | `Gorilla.Wallet_<version>_aarch64.dmg` |
| macOS, Intel | `Gorilla.Wallet_<version>_x64.dmg` |
| Windows (x64 / ARM64) | `Gorilla.Wallet_<version>_x64-setup.exe` / `_arm64-setup.exe` |
| Linux, Intel/AMD | `Gorilla.Wallet_<version>_amd64.AppImage` (standalone), `_amd64.deb`, `.x86_64.rpm` |
| Linux, ARM64 | `Gorilla.Wallet_<version>_aarch64.AppImage` (standalone), `_arm64.deb`, `.aarch64.rpm` |

macOS builds are signed with an Apple Developer ID and notarized, so they open without a warning. Windows installers
are unsigned (More info → Run anyway); on Linux `chmod +x` the AppImage and run it.

The app asks GitHub for the latest release when it opens and every 6 hours. When there is a newer one it offers it once,
and an **Update available** button stays above the version at the bottom of the sidebar. In the desktop app **Update now**
downloads it, checks its signature, installs it and relaunches; if that fails, the installer can still be downloaded.

## Run it locally

Requires [git](https://git-scm.com), **Node 24** (see `.nvmrc`; [nvm](https://github.com/nvm-sh/nvm) makes it easy)
and [pnpm](https://pnpm.io) (`corepack enable` sets it up).

```bash
git clone https://github.com/agustinkassis/gorilla-wallet.git
cd gorilla-wallet
nvm use               # Node 24
pnpm install          # also generates the Prisma client
pnpm dev              # applies migrations, starts on http://localhost:3000
```

Open http://localhost:3000 and create or import a wallet. For a production server: `pnpm build && pnpm start`. To
build the desktop app instead, see [Desktop app](#desktop-app).

`dev` and `start` listen on `127.0.0.1` only. Without `ALLOWED_PUBKEYS` the API also refuses any request not addressed
to localhost or coming from another site, so never expose that port (not even behind a reverse proxy). To use it from
other machines, set `ALLOWED_PUBKEYS` and run `pnpm db:migrate && pnpm next start -H 0.0.0.0` (or proxy to it).

## Wallets

For local terminal use without starting Next.js, install `gorilla` with
`pnpm link --global`. See [CLI installation, commands and examples](docs/CLI.md).

Switch wallets from the top of the sidebar; add more with **Add wallet** (Sparrow-style):

- **Create**: new 12/24 recovery words generated in the browser, a backup check, optional BIP39 passphrase.
- **Import words**: restore from existing BIP39 words (live word and checksum validation).
- **Watch-only**: an xpub/zpub (mainnet) or tpub/vpub (testnets), with optional path and master fingerprint. Shown
  with a *Watch-only* badge; every send action is disabled.
- **`.env` wallet**: `SEED_PHRASE` (optional) appears as the default wallet; its seed is never stored.

Software wallets keep their recovery words in SQLite **encrypted with the wallet's password**
(scrypt N=2¹⁶ + AES-256-GCM). The password is asked for at signing time and the seed is decrypted in memory
for that signature only. The password is optional: without one the words are stored unencrypted and signing asks
for nothing. Every wallet syncs in the background over one shared Electrum connection per chain.

Each wallet has an account per family of networks: mainnet (Bitcoin, Blake, eCash) at `m/84'/0'/0'` and testnets (Testnet4,
Testnet3, Signet, SHRINCSNET) at `m/84'/1'/0'`, like Sparrow and Electrum. New wallets get both; a password-protected wallet from
an earlier version asks for its password once to enable testnets.

## Networks

Pick the network in the navbar (top right): **Bitcoin**, **Blake**, **eCash**, **Testnet4**, **Testnet3**,
**Signet** or **SHRINCSNET**, one at a time. A fork's replay pairs sync along in the background (on Bitcoin, Blake and eCash too; on a
fork, Bitcoin), so replay checks and the replay guards always have both chains.

Every chain is data in [`lib/chains.ts`](lib/chains.ts): address family, colors, default sources, and features such as
SIGHASH_UNIFIED replay protection, consensus output limits and its replay pair. Adding a chain is adding an entry.
Each chain can use several Electrum servers and mempool.space-compatible explorers, tried in order: edit them in
**Settings → Networks** (or reset to the defaults), or set `<CHAIN>_ELECTRUM` / `MEMPOOL_<CHAIN>_URL` in `.env`.

## Features

- **Optional Nostr login** (NIP-07 extension) with `ALLOWED_PUBKEYS`: avatar in the navbar, NIP-98 + allowlist on every
  API call. Without it, local-only access
- **Live balances and transactions** over SSE from Electrum/Fulcrum subscriptions, with server failover
- **Send**: batch recipients, Send max, coin control (auto-suggested UTXOs), fee manager with mempool estimates
- **Review → Sign → Broadcast** modal: unsigned PSBT as animated QR (UR `crypto-psbt`, BBQr, base64, `.psbt`); sign here,
  or bring back a tx **signed on another device** (scan UR/BBQr with the camera, paste, or load `.psbt`/`.txn`), which is
  finalized and verified against the reviewed transaction (same txid, valid signatures, `0x21` on Blake); then broadcast
- **Fee bumping**: RBF (redesign the replacement: add coins, change amounts, take the fee from the payment) and CPFP
- **Replay** (Bitcoin ↔ Blake, eCash): analyze rebroadcasting any transaction in your history on the other chain, including
  incoming ones that spend someone else's coins, with an inputs → tx → outputs graph and the reason it works or not,
  then broadcast it
- **Networks**: Bitcoin, Blake, eCash, Testnet4, Testnet3, Signet and SHRINCSNET (post-quantum signet: the wallet's own addresses there are P2MR `tb1z…`, faucet, latest P2MR txs and Tripwire status) from the navbar, with editable sources per chain
- **P2MR on SHRINCSNET**: wallets are [Hashstone](https://hashstone.space) (tapscript leaf 0xc0 with secp256k1, 66-byte P-521 and SHRINCS keys), and the first time a wallet opens SHRINCSNET it chooses only its kind, for good:
  - *Double protection* (default): secp256k1 + P-521 on everyday spends; the fallback leaf adds SHRINCS to both
  - *Lowest fee* (`tapscript`, called HashCover before): secp256k1 on everyday spends; SHRINCS alone is the fallback leaf
  - *Always SHRINCS*: a single leaf, secp256k1 + P-521 + SHRINCS on every spend

  Sends use the everyday leaf unless you pick SHRINCS: stateful (65 signatures per wallet, counters reserved before signing and recovered from the chain, then stateless) or stateless. A restore needs the words, passphrase and that kind. Double and Always have SHRINCS keys of their own, so the same words under another kind can't reuse a one-time key. The SHRINCS and P-521 secrets are hashed straight from the BIP39 seed and account path (no secp256k1 key in between, so a broken xpub doesn't reveal them). Wallets made with *Waystone* keep working ([delvingbitcoin.org/t/3789](https://delvingbitcoin.org/t/waystone-bitcoin-cryptography-upgrade-proposal/3789): 0xc2 P-521 + SHRINCS hybrid, + SHRINCSNET's Tripwire-guarded 0xc4 P-521 leaf), but it's no longer offered; *Delving* ones pick again. SHRINCS and both P-521 Schnorr schemes are TypeScript ports checked against the BIPs' and SHRINCSNET's vectors and live spends (`scripts/check-shrincs.ts`)
- **Explorer** (Apps): a mempool.space-style explorer on every chain, from its own mempool API: projected and mined
  blocks, fees, mempool, difficulty adjustment, latest transactions, and block / tx / address pages with search
- **Sats / BTC switch** in the navbar: every amount in the app in sats or in coins
- **Coin control**: freeze / unfreeze, labels on coins, addresses and txs, BIP-329 export/import
- **Receive**: next unused address with QR, gap-limit discovery (20 receive / 10 change), change on the internal chain
- **Notifications**: toast, sound, animation and system notification on incoming payments and confirmations
- **Light / dark / system theme**, switched with a circular reveal; glass surfaces, page and list transitions
- **Local SQLite cache** (Prisma): addresses, UTXOs, txs, raw txs, block times, labels, settings; warm start, Electrum status-hash sync

## Modules

Modules add pages (sidebar → Apps), dashboard cards and transaction types (Send), per chain. Each runs in a sandboxed
frame with no access to keys, passwords or the wallet's data: only a small API (network info, receive address,
balance, proposing transactions you review and sign, its own storage, HTTPS to the hosts it declares), limited to the
permissions shown in **Settings → Modules**, where each one is turned on or off. See [docs/MODULES.md](docs/MODULES.md)
to write one; `modules/example` is the reference.

## Blake2b (XBT)

Select **Blake** or **Bitcoin** in the navbar: the same keys are tracked on both chains of the BLAKE2b fork:

- Blake sends are signed with **SIGHASH_UNIFIED** (`ALL|UNIFIED = 0x21`, Bitcoin Knots v29.4.1+), which Bitcoin rejects:
  they can't be replayed to move your BTC. Verified against the 166 reference vectors in `scripts/vectors/`.
- Bitcoin sends can carry a **Bitcoin-only OP_RETURN** (≥ 84 bytes). Blake's consensus rejects OP_RETURNs over 83 bytes
  (until 2027-09-01), so the transaction can never confirm there. The send form warns when a BTC spend of pre-fork coins
  could be replayed on Blake.
- Blake transactions refuse OP_RETURN outputs and output scripts over 34 bytes (Blake consensus).
- **Replay analysis** checks, per input and output: the coin is unspent on the target chain (asked to its Electrum
  server, for anyone's coin), the signatures aren't SIGHASH_UNIFIED when going to Bitcoin, outputs fit the target's
  consensus rules, the locktime is final there, the tx isn't already there, and the fee against the target's estimates.
  Transactions spending someone else's coins can be replayed too (e.g. a payment you received, so you also get its
  Blake coins): those coins move exactly where their owner sent them on the source chain. The server re-runs the
  analysis and broadcasts the source chain's own bytes.

## eCash (ECX, BIP300)

[eCash](https://github.com/eCash-com/fast-facts) is LayerTwo Labs' hard fork of Bitcoin (Bitcoin Core 31.1) that
activates drivechains (BIP300/301). Keys and addresses are Bitcoin's: the same wallet holds both.

- **eCash (ECX)**: mainnet, live since 2026-10-29, forked at block 973,728. Electrum `ssl://explorer.ecash.ninja:50002`
  (`tcp://…:50001` fallback), explorer/API `https://explorer.ecash.ninja` (mempool.space-compatible). Its betanet
  (eCash Beta, pECX) stopped at block 974,075 on 2026-10-31 and lost its servers, so it was removed: a migration drops
  its synced data and moves a wallet that had it selected to eCash.
- eCash sends use replay **nLockTime 499,999,998** (LayerTwo Labs' network catalog) with RBF inputs: eCash treats it
  as final, Bitcoin and Blake as a block ~500M blocks away, so it never confirms there. The signer and broadcast refuse
  an eCash transaction without it.
- Nothing marks a Bitcoin transaction as invalid on eCash. **Not replayable on eCash** (Bitcoin sends) instead
  spends at least one coin eCash lacks (received after the fork, or already split there), so eCash rejects the whole
  transaction. On eCash, **Split coins** sends your coins still shared with Bitcoin to yourself, protected: afterwards
  Bitcoin spends of them can't be replayed onto eCash.
- **Deposit to a sidechain** (Send → *Deposit to a sidechain*, BIP300 M5): paste a sidechain deposit address
  (`s9_<address>_<checksum>` from Thunder, BitNames, BitAssets, Photon…). The transaction spends the sidechain's
  treasury (CTIP, unsigned) with your coins into a new treasury holding both, followed by an OP_RETURN with the sidechain
  address. Active slots and treasuries come from a bip300301_enforcer (`ECX_ENFORCER`, default
  `https://seed.ecash.eu.com/enforcer`); the signer refuses inactive slots (their output would be anyone-can-spend) and
  stale treasuries. eCash's OP_DRIVECHAIN is OP_NOP8 (`0xb7`), not BIP300's OP_NOP5.
- **Drivechains** (sidebar, on eCash): the active sidechains with their treasuries, slot proposals and
  their votes, and guided flows. **Peg in** checks the sidechain's deposit address (slot and checksum) and opens Send
  with it, and lists your past deposits there. **Peg out** starts in the sidechain's wallet: copy a fresh, labeled
  address here, withdraw to it there, then follow the sidechain's withdrawal bundles (collecting acks, paid, failed) until
  miners approve them (eCash: 6,048 acks within 12,096 blocks) and the payout arrives.

## Configuration

Copy `.env.example` to `.env` only to change a default.

| Variable | Purpose |
|---|---|
| `SEED_PHRASE` | Optional default wallet (BIP39). Never sent to the browser or stored |
| `DERIVATION_PATH` | Its account path, default `m/84'/0'/0'` (P2WPKH) |
| `ALLOWED_PUBKEYS` | Optional npub/hex allowlist. Set: every API call needs a NIP-98 login from one of these keys. Unset: no login, localhost only |
| `<CHAIN>_ELECTRUM` | Comma-separated `tcp://` / `ssl://` Electrum servers, tried in order (`BTC_ELECTRUM`, `XBT_ELECTRUM`, `ECX_ELECTRUM`, `TBTC4_ELECTRUM`, …). Settings → Networks overrides it |
| `<CHAIN>_ENFORCER` | BIP300 enforcers (Connect/HTTP) for sidechains, comma-separated (`ECX_ENFORCER`) |
| `ELECTRUM_SELF_SIGNED` | Comma-separated Electrum hosts whose `ssl://` certificate isn't verified (a self-signed node you trust). Every other `ssl://` server needs a valid certificate |
| `MEMPOOL_<CHAIN>_URL` | mempool.space-compatible APIs: fees, broadcast, explorer links (`MEMPOOL_BTC_URL`, …) |
| `DATABASE_URL` | SQLite file (default `file:./data/wallet.db`) |

## Desktop app

`src-tauri/` wraps the app in [Tauri](https://tauri.app) for macOS, Windows and Linux. It bundles the Next.js server
(standalone) and Node, starts them on `localhost`, and keeps the database and `server.log` in the
OS app-data folder (`com.gorillawallet.desktop`). No `.env` is read or bundled, so it runs without login, reachable only
from this machine.

Building needs [Rust](https://rustup.rs) and, on Linux, `libwebkit2gtk-4.1-dev librsvg2-dev patchelf`:

```bash
pnpm tauri build      # installers in src-tauri/target/release/bundle/
```

Builds are native (Node and better-sqlite3 are bundled for the host), so each OS/arch builds on its own:
`.github/workflows/desktop.yml` builds macOS (arm64, x64), Windows (x64, arm64) and Linux (x64, arm64) as workflow
artifacts; a `v*` tag also creates a draft release (see [Releasing](#releasing)). macOS builds are Developer ID signed
and notarized when the secrets below exist (ad-hoc signed otherwise, except on a tag, which fails); Windows installers
are unsigned (SmartScreen: More info → Run anyway). The app icon, favicon and sidebar use the official logo
(`src-tauri/app-icon.svg`, `components/logo.tsx`); after changing it, run `pnpm tauri icon src-tauri/app-icon.svg` and
keep only the files already in `src-tauri/icons/`. The boot screens (`src-tauri/splash/`, `components/splash.tsx`) show
the cover image with a progress bar and the version.

### Signed macOS builds

macOS only opens downloaded apps without a warning when they are signed with an Apple **Developer ID** and notarized
by Apple. The workflow does both with these repository secrets (GitHub → Settings → Secrets and variables → Actions).
They are already set; this is how to set them up again (new certificate, renewed or revoked key, another repository).

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | Your *Developer ID Application* certificate exported as `.p12`, base64-encoded |
| `APPLE_CERTIFICATE_PASSWORD` | The password you set when exporting that `.p12` |
| `APPLE_API_KEY_ID` | An App Store Connect API key's Key ID (used to notarize) |
| `APPLE_API_ISSUER` | That key's Issuer ID |
| `APPLE_API_KEY_P8` | The contents of the key's `AuthKey_<KeyID>.p8` file |

1. **Join the Apple Developer Program** at <https://developer.apple.com/programs/enroll/> (99 USD/year; an organization
   needs a D-U-N-S number). Approval usually takes a day or two.
2. **Create the certificate** (as the account holder): in Xcode, Settings → Accounts → your team → Manage
   Certificates → **+** → *Developer ID Application*. Without Xcode: Keychain Access → Certificate Assistant → Request a
   Certificate From a Certificate Authority (saved to disk), then upload it at
   <https://developer.apple.com/account/resources/certificates/add> as *Developer ID Application* (G2 Sub-CA) and
   double-click the downloaded `.cer`.
3. **Export it**: Keychain Access → login → My Certificates → *Developer ID Application: Your Name (TEAMID)* (with its
   private key) → Export → `DeveloperID.p12`, with a password.
4. **Create an API key for notarization**: <https://appstoreconnect.apple.com> → Users and Access → Integrations →
   App Store Connect API → **Team Keys** (not *Individual Keys*: those have no Issuer ID) → **+**, access *Developer* →
   download `AuthKey_<KeyID>.p8` (only downloadable once) and note its Key ID. The **Issuer ID** is the UUID shown
   above that table (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`, with a Copy button).
5. **Add the secrets**:

   ```bash
   base64 -i DeveloperID.p12 | gh secret set APPLE_CERTIFICATE --repo agustinkassis/gorilla-wallet
   gh secret set APPLE_CERTIFICATE_PASSWORD --repo agustinkassis/gorilla-wallet   # prompts for it
   gh secret set APPLE_API_KEY_ID --repo agustinkassis/gorilla-wallet --body "<Key ID>"
   pbpaste | tr -d '[:space:]"' | gh secret set APPLE_API_ISSUER --repo agustinkassis/gorilla-wallet   # Issuer ID copied
   gh secret set APPLE_API_KEY_P8 --repo agustinkassis/gorilla-wallet < AuthKey_<KeyID>.p8
   ```

6. **Check** with a run from Actions → Desktop → Run workflow: the macOS jobs import the certificate into a temporary
   keychain, sign the app, the bundled Node and its native modules with the hardened runtime, notarize with the API
   key, staple the ticket and check that Gatekeeper accepts it. Then delete the local `.p12` and `.p8`.

The Developer ID certificate expires after 5 years, and the Apple Developer Program needs renewing every year: an
expired membership fails notarization.

### Signed updates

The desktop app only installs updates signed with the updater's own key (separate from Apple's), for the exact version
announced. Its public half is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`; the private half is a repository
secret. To create them (once):

```bash
pnpm tauri signer generate -w ~/.tauri/gorilla-wallet.key    # asks for a password
gh secret set TAURI_SIGNING_PRIVATE_KEY --repo agustinkassis/gorilla-wallet < ~/.tauri/gorilla-wallet.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --repo agustinkassis/gorilla-wallet    # prompts for it
cat ~/.tauri/gorilla-wallet.key.pub                          # paste into pubkey
```

**Back up the key and its password.** Installed apps trust only that key: without it they can't update themselves again,
and everyone has to install the next version by hand. The release job signs every package and publishes `latest.json`, the
manifest the app reads (`scripts/latest-json.mjs`); it fails if the secret and `pubkey` don't match.

### Releasing

Every release ships the same installers: macOS (arm64, x64), Windows (x64, arm64), Linux (x64, arm64).

1. On `main`, bump `version` in `package.json` (e.g. `0.1.1`), commit and push.
2. Tag that commit with the same version and push the tag:

   ```bash
   git tag v0.1.1 && git push origin v0.1.1
   ```

3. Wait for [Actions → Desktop](https://github.com/agustinkassis/gorilla-wallet/actions/workflows/desktop.yml) (about 15
   minutes). On a tag the workflow fails rather than ship something incomplete: the tag must equal `v` + the
   `package.json` version, the macOS apps must be Developer ID signed, notarized and accepted by Gatekeeper, and the
   draft release is only created when all six builds succeed. A flaky failure: Re-run failed jobs (the release job
   replaces the files of an existing draft). A failure that needs a code fix: delete the tag
   (`git push --delete origin v0.1.1 && git tag -d v0.1.1`), fix on `main` and tag again.
4. Open the draft on [Releases](https://github.com/agustinkassis/gorilla-wallet/releases), review the generated notes
   and files (10 installers: two `.dmg`, two `-setup.exe`, and an AppImage, `.deb` and `.rpm` per Linux arch; the macOS
   updates, two `.app.tar.gz`; `latest.json`; and the social image `gorilla-wallet-v<version>-landscape.png`), and
   **Publish release**: from then on installed apps offer it.
5. Announce it with the social images (see [docs/SOCIAL.md](docs/SOCIAL.md)): the landscape one is already in the
   release; `pnpm social` makes the square one. Update their features in `docs/social/template.html` before tagging.

## Scripts

| Command | |
|---|---|
| `pnpm dev` / `pnpm start` | Migrate, then run (dev / production) |
| `pnpm build` | Production build |
| `pnpm check` | Self-checks: SIGHASH_UNIFIED vectors, signing round trips, coin selection, fee math, NIP-98 |
| `pnpm check:cli` | CLI and core checks against isolated SQLite and simulated Electrum/mempool servers |
| `pnpm check:cli:regtest` | CLI end-to-end checks against isolated Bitcoin Core and Electrum/Esplora in Docker, with mined confirmations |
| `pnpm lint` | ESLint |
| `pnpm db:migrate` | Apply Prisma migrations |
| `pnpm tauri build` | Desktop app for this OS/arch (see above) |
| `pnpm social` | Social images for the current version in `social/` (see [docs/SOCIAL.md](docs/SOCIAL.md)) |

## Security model

- The backend signs only inputs that are provably this wallet's coins (derivation path, fingerprint and script checked
  against the real parent transaction), refuses frozen coins and chain-rule violations, and caps fee rates.
- POST bodies are bound to the NIP-98 signature (`payload` tag). Each write event is accepted once, including across restarts; clients must sign a fresh event for retries.
- `ssl://` Electrum servers must present a valid certificate, except hosts listed in `ELECTRUM_SELF_SIGNED`; `tcp://`
  servers are unauthenticated. Raw transactions are checked against their txid, from the network and from the cache.
- Software wallets with a password store their recovery words only encrypted with it; a stolen database can't spend
  them. Wallets created without a password can be spent by anyone with the database.
  Watch-only wallets can't sign. `.env` and `data/` are git-ignored.
- Modules run in sandboxed, opaque-origin frames with no network of their own; the API refuses requests from them, and
  they reach the wallet only through permission-checked messages ([docs/MODULES.md](docs/MODULES.md#security-model)).

## Layout

```
app/(wallet)/        pages (dashboard, send, receive, transactions, utxos, settings, module apps)
app/(module)/        module frames (sandboxed, own root layout)
app/api/             API routes
components/          UI (shadcn/ui), providers, QR
lib/chains.ts        chain registry: networks, address families, features, default sources
lib/wallet.ts        shared types and address helpers
lib/tx.ts            coin selection, fee policies, PSBT building, per-chain output rules
lib/unified-sighash.ts  SIGHASH_UNIFIED
lib/server/          wallets, seed encryption, auth, Electrum client, sync engine, signer, settings, labels (server-only)
lib/modules/         module types and the SDK modules use
modules/             module registry and modules (docs/MODULES.md)
prisma/              schema and migrations
scripts/check.ts     pnpm check
scripts/desktop.mjs  desktop bundle inputs (Next.js standalone server + Node sidecar)
src-tauri/           desktop app (Tauri)
```
