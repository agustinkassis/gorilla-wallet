import { NextResponse, type NextRequest } from "next/server"

const dev = process.env.NODE_ENV === "development"

/**
 * Module frames (app/(module), /m/*): sandboxed even when opened outside the wallet's iframe (opaque origin: no
 * cookies, storage or same-origin API calls), and no network of their own: they reach the wallet, its server and the
 * hosts in their manifest only through the host frame (components/module-frame.tsx).
 * `next dev` won't serve its chunks to an opaque origin, so in dev each module gets its own origin instead,
 * <id>.localhost (the API refuses those hosts); /m/* on any other host stays sandboxed there too.
 *
 * Set per request, not in next.config headers: WebKit (Safari, the macOS desktop app) never matches 'self' in a
 * sandboxed document, so its own chunks would be blocked. Naming the origin the page was requested from loads them.
 */
const moduleCsp = (sandbox: boolean, self: string) =>
  [
    ...(sandbox ? ["sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"] : []),
    `default-src ${self}`,
    `script-src ${self} 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src ${self} 'unsafe-inline'`,
    `img-src ${self} data: blob:`,
    `font-src ${self} data:`,
    // dev: Next's hot reload socket; production: nothing
    `connect-src ${dev ? `${self} ws: wss:` : "'none'"}`,
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${dev ? "http://localhost:* http://127.0.0.1:*" : self}`,
  ].join("; ")

export function proxy(req: NextRequest) {
  const host = req.headers.get("host") ?? ""
  // a plain host[:port] only, so the header can't smuggle in other directives
  const origin = /^[\w.-]+(:\d+)?$|^\[[\da-f:]+\](:\d+)?$/i.test(host) ? ` ${req.nextUrl.protocol}//${host}` : ""
  const res = NextResponse.next()
  res.headers.set("Content-Security-Policy", moduleCsp(!(dev && /\.localhost(:\d+)?$/i.test(host)), `'self'${origin}`))
  return res
}

export const config = { matcher: "/m/:path*" }
