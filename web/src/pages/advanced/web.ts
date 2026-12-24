// What a change of the web address does to who can open the page. The Pi
// tries another port before it saves it; an address that it does not have is
// saved without a word, and the page then does not start.

import { destination, isAll, reachOf, urlOf } from "@/data/address"
import type { WebCfg } from "@/data/types"

export interface Outcome {
  /** What will happen, in words for people. */
  text: string
  /** Someone can be locked out by it. */
  danger: boolean
}

interface Around {
  here: Pick<Location, "protocol" | "hostname" | "origin">
  /** The addresses of the Pi, as URLs. */
  addresses: string[]
  password: boolean
  /** Tailscale shares the page with HTTPS, on the port it has now. */
  shared: boolean
  path: string
}

export const hostsOf = (addresses: string[]) => addresses.map((url) => new URL(url).hostname)

export function outcomeOf(before: WebCfg, web: WebCfg, around: Around): Outcome {
  const { here, addresses, password, shared, path } = around
  const back = `To set it back you need SSH: change it in ${path} on the Pi, and restart the service there.`
  if (!web.enabled)
    return {
      text: `The web page is switched off, and it does not come back by itself. ${back}`,
      danger: true,
    }
  const to = destination(web, here, addresses)
  const reach = reachOf(web.bind, hostsOf(addresses))
  if (reach === "unknown")
    return {
      text: `The Pi has no address ${web.bind} now, and it does not check that. If it is not there after the restart, this page opens nowhere. ${back}`,
      danger: true,
    }
  if (to.how === "pi")
    return {
      text: `Only a browser on the Pi itself can open this page then, so you cannot use it here any more. ${back}`,
      danger: true,
    }
  const login = password ? " You log in again there." : ""
  const lost =
    shared && (web.port !== before.port || !isAll(web.bind))
      ? " The address with HTTPS stops working until you turn it off and on under Settings."
      : ""
  if (to.how === "leave")
    return {
      text: `You opened this page over HTTPS, which ends with this change.${to.url ? ` Open ${to.url} after that.` : ""} ${back}`,
      danger: true,
    }
  const other =
    web.bind !== before.bind && reach === "one"
      ? ` The other addresses of the Pi do not open it any more.`
      : ""
  return {
    text: `RackScreen restarts and then answers at ${to.url}. This page goes there by itself.${login}${other}${lost}`,
    danger: other !== "",
  }
}

export interface WayIn {
  url: string
  open: boolean
}
/** Every address of the Pi, and whether the page opens there. */
export function waysIn(web: WebCfg, addresses: string[]): WayIn[] {
  const hosts = hostsOf(addresses)
  const reach = reachOf(web.bind, hosts)
  const ways = hosts.map((host) => ({
    url: urlOf(host, web.port),
    open: web.enabled && (reach === "all" || (reach === "one" && urlOf(host, 80) === urlOf(web.bind, 80))),
  }))
  return [
    ...ways,
    { url: urlOf("localhost", web.port), open: web.enabled && (reach === "all" || reach === "pi") },
  ]
}

/** What was typed as a port, or what is wrong with it. */
export function readPort(text: string): { value: number; error?: undefined } | { error: string } {
  const port = Number(text)
  return /^\d+$/.test(text.trim()) && port >= 1 && port <= 65535
    ? { value: port }
    : { error: "A port goes from 1 to 65535." }
}
