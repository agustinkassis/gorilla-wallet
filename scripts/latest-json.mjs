// The desktop updater's manifest (release job of .github/workflows/desktop.yml): signs every update package in a folder
// and writes latest.json next to them. Usage: node scripts/latest-json.mjs <folder>
// Needs TAURI_SIGNING_PRIVATE_KEY (and its _PASSWORD, if it has one): README → Signed updates.
import { execFileSync } from "node:child_process"
import { createHash, createPublicKey, verify } from "node:crypto"
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url)))
const { version } = read("../package.json")
const { pubkey } = read("../src-tauri/tauri.conf.json").plugins.updater
const REPO = "https://github.com/agustinkassis/gorilla-wallet/releases/download"

/** The updater's platform → the end of its package's name. Installed .deb and .rpm update with their own kind. */
const PACKAGES = {
  "darwin-aarch64": "_aarch64.app.tar.gz",
  "darwin-x86_64": "_x64.app.tar.gz",
  "windows-x86_64": "_x64-setup.exe",
  "windows-aarch64": "_arm64-setup.exe",
  "linux-x86_64": "_amd64.AppImage",
  "linux-x86_64-deb": "_amd64.deb",
  "linux-x86_64-rpm": ".x86_64.rpm",
  "linux-aarch64": "_aarch64.AppImage",
  "linux-aarch64-deb": "_arm64.deb",
  "linux-aarch64-rpm": ".aarch64.rpm",
}

/** minisign: base64 of a text file whose second line is algorithm (2 bytes), key id (8), then the key or signature. */
const decode = (text) => Buffer.from(Buffer.from(text, "base64").toString().split("\n")[1] ?? "", "base64")

/** The check installed apps make: a secret that doesn't match the app's public key would strand them on this version. */
function check(data, signature) {
  const [key, sig] = [decode(pubkey), decode(signature)]
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)])
  const hash = createHash("blake2b512").update(data).digest()
  return key.length === 42 && verify(null, hash, createPublicKey({ key: spki, format: "der", type: "spki" }), sig.subarray(10))
}

const dir = process.argv[2]
const files = readdirSync(dir, { recursive: true })
const platforms = {}
for (const [platform, suffix] of Object.entries(PACKAGES)) {
  const name = files.find((f) => f.endsWith(suffix))
  if (!name) throw new Error(`No *${suffix} in ${dir}`)
  const file = join(dir, name)
  execFileSync(process.execPath, [new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url).pathname, "signer", "sign", "--app-version", version, file], {
    stdio: ["ignore", "ignore", "inherit"],
  })
  const signature = readFileSync(`${file}.sig`, "utf8").trim()
  rmSync(`${file}.sig`) // it travels in latest.json
  if (!check(readFileSync(file), signature)) throw new Error("TAURI_SIGNING_PRIVATE_KEY doesn't match plugins.updater.pubkey in src-tauri/tauri.conf.json")
  // GitHub turns the spaces of a release file's name into dots
  platforms[platform] = { signature, url: `${REPO}/v${version}/${name.split(/[\\/]/).at(-1).replaceAll(" ", ".")}` }
}
writeFileSync(join(dir, "latest.json"), JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }, null, 2))
console.log(`latest.json: v${version}, ${Object.keys(platforms).length} platforms`)
