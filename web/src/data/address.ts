// Where the web page answers, by `web` in the config. The Pi does not know
// from which address it is looked at, so where to go next is worked out here.

import type { WebCfg } from "./types"

const V4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
export const isIp = (text: string) =>
  V4.test(text) || (/^[\da-f:]+$/i.test(text) && /:.*:/.test(text) && !/:::/.test(text))

/** Who can open the page when it listens on an address. */
export type Reach =
  /** Every network the Pi is in. */
  | "all"
  /** Only a browser on the Pi. */
  | "pi"
  /** One address of the Pi. */
  | "one"
  /** An address the Pi does not have now, so the page would not start. */
  | "unknown"

const plain = (host: string) =>
  host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
export const isLoopback = (host: string) => /^(127\.|::1$|localhost$)/.test(plain(host))
export const isAll = (host: string) => ["0.0.0.0", "::"].includes(plain(host))

export function reachOf(bind: string, known: string[]): Reach {
  if (isAll(bind)) return "all"
  if (isLoopback(bind)) return "pi"
  return known.some((ip) => plain(ip) === plain(bind)) ? "one" : "unknown"
}

export function urlOf(host: string, port: number): string {
  const name = plain(host)
  return `http://${name.includes(":") ? `[${name}]` : name}${port === 80 ? "" : `:${port}`}`
}

/** The addresses that open the page: the Pi names all it has, also those it does not listen on. */
export function openAt(addresses: string[], bind: string): string[] {
  if (isAll(bind)) return addresses
  return addresses.filter((url) => plain(new URL(url).hostname) === plain(bind))
}

export type Destination =
  /** The page can go there by itself. */
  | { how: "go"; url: string }
  /** This browser came in over an address that does not lead to the new one. */
  | { how: "leave"; url: string | null }
  | { how: "pi" | "off"; url: null }

/** Where the page is after `web` changed to `web`, for a browser that is at `here`. */
export function destination(
  web: WebCfg,
  here: Pick<Location, "protocol" | "hostname" | "origin">,
  addresses: string[] = []
): Destination {
  if (!web.enabled) return { how: "off", url: null }
  const only = !isAll(web.bind)
  if (here.protocol === "https:") {
    // Tailscale shares one port of the Pi itself, and goes on doing that
    const first = only && !isLoopback(web.bind) ? web.bind : addresses[0] && new URL(addresses[0]).hostname
    return { how: "leave", url: first ? urlOf(first, web.port) : null }
  }
  if (isLoopback(web.bind) && !isLoopback(here.hostname)) return { how: "pi", url: null }
  return { how: "go", url: urlOf(only && !isLoopback(web.bind) ? web.bind : here.hostname, web.port) }
}
