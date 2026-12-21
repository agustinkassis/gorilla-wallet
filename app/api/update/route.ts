import { connection } from "next/server"
import { REPO, updateFrom, type Update } from "@/lib/update"

const HOUR = 3_600_000
let cached: { at: number; update: Promise<Update | null> } | undefined

async function check(): Promise<Update | null> {
  try {
    // `latest` skips drafts and prereleases
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "gorilla-wallet" },
      signal: AbortSignal.timeout(10_000),
    })
    return res.ok ? updateFrom(await res.json(), process.env.APP_VERSION!, process.platform, process.arch) : null
  } catch {
    return null // offline or rate limited: asked again in an hour
  }
}

/**
 * GET → {update}: a newer release, with the installer for the system this server runs on, or null. Public like
 * /api/access (nothing private, and a login would ask for a signature on every check); GitHub is asked once an hour.
 */
export async function GET() {
  await connection()
  if (!cached || Date.now() - cached.at > HOUR) cached = { at: Date.now(), update: check() }
  return Response.json({ update: await cached.update })
}
