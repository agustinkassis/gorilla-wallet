"use client"
// The app's version at the bottom of the sidebar and, when GitHub has a newer release, the button and dialog to get it.

import { useEffect, useState, type ReactNode } from "react"
import { ArrowRightIcon, CircleArrowUpIcon, DownloadIcon, Loader2Icon, ExternalLinkIcon, ShieldCheckIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { GorillaLogo } from "@/components/logo"
import type { Update } from "@/lib/update"

const VERSION = process.env.APP_VERSION
const EVERY = 6 * 3_600_000
/** the version whose dialog already opened by itself: each release interrupts once, then only the button stays */
const SEEN_KEY = "gorilla:update-seen"

export function AppVersion() {
  const [update, setUpdate] = useState<Update | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const check = async (first: boolean) => {
      const found = await fetch("/api/update").then((r) => r.json() as Promise<{ update: Update | null }>).then((r) => r.update, () => null)
      if (!found) return // a failed check doesn't take the button away
      setUpdate(found)
      // only on opening the app, never in the middle of something
      if (!first || localStorage.getItem(SEEN_KEY) === found.version) return
      localStorage.setItem(SEEN_KEY, found.version)
      setOpen(true)
    }
    void check(true)
    const timer = setInterval(() => void check(false), EVERY)
    return () => clearInterval(timer)
  }, [])

  return (
    <>
      {update && (
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={() => setOpen(true)}
              tooltip={`Update to v${update.version}`}
              className="bg-primary/10 font-medium text-foreground ring-1 ring-primary/25 ring-inset hover:bg-primary/20 active:bg-primary/20 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1"
            >
              <CircleArrowUpIcon className="text-primary" />
              <span className="flex-1">Update available</span>
              <span className="font-mono text-xs font-normal text-muted-foreground group-data-[collapsible=icon]:hidden">v{update.version}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      )}
      <p className="px-2 font-mono text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">Gorilla Wallet v{VERSION}</p>
      {update && <UpdateDialog key={update.version} update={update} open={open} onOpenChange={setOpen} />}
    </>
  )
}

function UpdateDialog({ update, open, onOpenChange }: { update: Update; open: boolean; onOpenChange: (open: boolean) => void }) {
  // by hand: the installer is downloading in the browser
  const [started, setStarted] = useState(false)
  // by itself: 0 to 1 while it downloads
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busy = progress !== null
  // rendered after a fetch, so in the browser only. The desktop app updates itself; a server is updated from git.
  const native = "__GORILLA_NATIVE__" in window
  const download = native ? update.download : null
  const mac = download?.url.endsWith(".dmg")
  const auto = native && update.auto && !error

  // the shell (src-tauri/src/main.rs) downloads, checks the signature, installs and relaunches the app
  const install = async () => {
    const onProgress = (e: Event) => setProgress((e as CustomEvent<number>).detail)
    setProgress(0)
    window.addEventListener("gorilla:update", onProgress)
    try {
      await (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string) => Promise<void> } }).__TAURI_INTERNALS__.invoke("install_update")
    } catch (e) {
      setError(typeof e === "string" ? e : (e as Error).message)
      setProgress(null)
    } finally {
      window.removeEventListener("gorilla:update", onProgress)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent showCloseButton={!busy} className="gap-5 p-6 sm:max-w-md">
        <DialogHeader className="items-center gap-3 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl bg-[#b20e18] shadow-md">
            <GorillaLogo className="size-11" />
          </div>
          <DialogTitle className="text-lg">{busy ? "Updating Gorilla Wallet" : started ? "Finish the update" : "A new version is ready"}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex items-center gap-2 font-mono text-xs">
              v{VERSION} <ArrowRightIcon className="size-3" aria-label="to" />
              <span className="rounded-full bg-primary/15 px-2 py-0.5 font-medium text-foreground">v{update.version}</span>
            </div>
          </DialogDescription>
        </DialogHeader>

        {started ? (
          <Steps
            steps={
              mac
                ? ["Wait for the download to finish in your browser, then open it.", "Quit Gorilla Wallet.", "Drag Gorilla Wallet to Applications and choose Replace.", "Open it again."]
                : ["Wait for the download to finish in your browser.", "Quit Gorilla Wallet.", "Run the installer, then open the app again."]
            }
          />
        ) : (
          <>
            {update.notes && (
              <div tabIndex={0} role="region" aria-label="What's new" className="max-h-[30vh] overflow-y-auto rounded-lg border bg-muted/30 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Notes text={update.notes} />
              </div>
            )}
            {!native && (
              <p className="text-xs text-muted-foreground">
                On your server, run <code className="font-mono text-foreground">git pull && pnpm install && pnpm build</code> and restart it.
              </p>
            )}
          </>
        )}

        {error && !started && (
          <p role="alert" className="text-xs text-destructive">
            The automatic update failed: {error.replace(/\.+$/, "")}. You can still install it yourself.
          </p>
        )}

        {native && (
          <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheckIcon className="size-3.5 shrink-0" /> Your wallets and settings stay on this computer.{auto && !busy && " The app relaunches when it's done."}
          </p>
        )}

        <DialogFooter className="-mx-6 -mb-6 px-6">
          {busy ? (
            <div className="flex w-full flex-col gap-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
                <Loader2Icon className="size-3.5 animate-spin" />
                <span className="flex-1">{progress < 1 ? "Downloading…" : "Installing, then relaunching…"}</span>
                {progress < 1 && <span className="font-mono tabular-nums">{Math.round(progress * 100)}%</span>}
              </div>
              <div role="progressbar" aria-label="Download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="h-1.5 overflow-hidden rounded-full bg-primary/15">
                <div className="h-full origin-left rounded-full bg-primary transition-transform duration-300" style={{ transform: `scaleX(${progress})` }} />
              </div>
            </div>
          ) : started ? (
            <>
              <Button asChild variant="ghost">
                <a href={download!.url} target="_blank" rel="noreferrer">
                  Download again
                </a>
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" autoFocus onClick={() => onOpenChange(false)}>
                Later
              </Button>
              {auto ? (
                <Button onClick={() => void install()}>
                  <CircleArrowUpIcon /> Update now
                </Button>
              ) : (
                // the desktop app opens new windows in the system browser
                <Button asChild>
                  {download ? (
                    <a href={download.url} target="_blank" rel="noreferrer" onClick={() => setStarted(true)}>
                      <DownloadIcon /> Download update · {Math.round(download.size / 1e6)} MB
                    </a>
                  ) : (
                    <a href={update.url} target="_blank" rel="noreferrer">
                      <ExternalLinkIcon /> View release
                    </a>
                  )}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const Steps = ({ steps }: { steps: string[] }) => (
  <ol className="flex flex-col gap-3">
    {steps.map((s, i) => (
      <li key={s} className="flex items-start gap-3 text-sm">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-medium tabular-nums">{i + 1}</span>
        {s}
      </li>
    ))}
  </ol>
)

/** **bold** and links (as their text) in one line of Markdown. */
const inline = (s: string): ReactNode[] =>
  s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .split(/\*\*(.+?)\*\*/g)
    .map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))

// ponytail: only what our release notes use (headings, bullets, bold, links); a Markdown library if they outgrow it
function Notes({ text }: { text: string }) {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("![") && !/^#+ Highlights$/i.test(l))
  return (
    <div className="flex flex-col gap-2 text-sm text-muted-foreground">
      {lines.map((l, i) => {
        if (/^#+ /.test(l)) return <h3 key={i} className="mt-2 font-medium text-foreground first:mt-0">{inline(l.replace(/^#+ /, ""))}</h3>
        if (/^[-*] /.test(l)) return <p key={i} className="relative pl-3.5 before:absolute before:top-2 before:left-0.5 before:size-1 before:rounded-full before:bg-primary">{inline(l.slice(2))}</p>
        return <p key={i}>{inline(l)}</p>
      })}
    </div>
  )
}
