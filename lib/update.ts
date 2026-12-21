// New releases: the repo's latest one, the installer for this system, and its notes. Used by app/api/update.

export const REPO = "agustinkassis/gorilla-wallet"

/** A release newer than the running version. */
export type Update = {
  version: string
  url: string
  notes: string
  /** the installer, to run by hand */
  download: { url: string; size: number } | null
  /** the desktop app can install it by itself: the release carries the updater's signed manifest */
  auto: boolean
}

type Release = { tag_name: string; html_url: string; body?: string | null; assets?: { name: string; size: number; browser_download_url: string }[] }

/** a > b for plain x.y.z versions (a leading v is fine); anything else is never newer. */
export function isNewer(a: string, b: string) {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number)
  const [x, y] = [parse(a), parse(b)]
  if (!x || !y) return false
  const i = x.findIndex((n, k) => n !== y[k])
  return i >= 0 && x[i] > y[i]
}

/** End of the installer's file name (README → Desktop builds). Linux has three formats: the user picks on the release page. */
const INSTALLER: Record<string, string> = {
  "darwin-arm64": "_aarch64.dmg",
  "darwin-x64": "_x64.dmg",
  "win32-x64": "_x64-setup.exe",
  "win32-arm64": "_arm64-setup.exe",
}

/** GitHub's latest release as an update over `current`, or null. Links outside the repo's releases are refused. */
export function updateFrom(release: Release, current: string, platform: string, arch: string): Update | null {
  const page = `https://github.com/${REPO}/releases/`
  if (!isNewer(release.tag_name, current) || !release.html_url.startsWith(page)) return null
  const suffix = INSTALLER[`${platform}-${arch}`]
  const asset = suffix && release.assets?.find((a) => a.name.endsWith(suffix) && a.browser_download_url.startsWith(page))
  return {
    version: release.tag_name.replace(/^v/, ""),
    url: release.html_url,
    // the hand-written part: GitHub's generated list of PRs follows it
    notes: (release.body ?? "").split(/^## What's Changed/m)[0].trim(),
    auto: !!release.assets?.some((a) => a.name === "latest.json"),
    download: asset ? { url: asset.browser_download_url, size: asset.size } : null,
  }
}
