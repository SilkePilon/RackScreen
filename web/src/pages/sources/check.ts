// Reads what someone typed for a setting: the value to save, or what is wrong
// with it in words for people. By the rules of `validate` in config.rs, so the
// Pi does not have to refuse it.

import type { FieldInfo } from "@/data/catalog"
import { getAt } from "@/data/path"
import type { SettingPath } from "@/data/settings"
import type { Config, SecretPath, SourceId } from "@/data/types"

export type Checked = { value: string | number; error?: undefined } | { error: string }

const no = (error: string): Checked => ({ error })
const yes = (value: string | number): Checked => ({ value })

const SECRET: Partial<Record<SettingPath, string>> = {
  "qbittorrent.pass": "password",
  "bambu.access_code": "access code",
  "electricity.token": "token",
  "github.token": "token",
  "homeassistant.token": "token",
}
/** What to call a secret in a sentence: "Paste the token." */
export const secretName = (path: SettingPath) => SECRET[path] ?? "key"

/** What to fill in when a setting that is needed is empty. */
const EMPTY: Partial<Record<SettingPath, string>> = {
  "k8s.kubeconfig": "Fill in the path of the kubeconfig.",
  "electricity.zone": "Fill in your zone, such as NL.",
  "jellyfin.url": "Fill in the address of Jellyfin.",
  "homeassistant.url": "Fill in the address of Home Assistant.",
  "spotify.client_id": "Paste the client ID of your Spotify app.",
  "bambu.host": "Fill in the address of the printer.",
  "bambu.serial": "Fill in the serial number of the printer.",
}
export const emptyText = (path: SettingPath, secret: boolean) =>
  secret ? `Paste the ${secretName(path)}.` : (EMPTY[path] ?? "This cannot be empty.")

const ADDRESS = /^[\w.-]+(:\d+)?(\/.*)?$/

function url(text: string, example: string): Checked {
  // an address without http:// can only mean one thing
  const full =
    !text.includes("://") && ADDRESS.test(text)
      ? `http://${text}`
      : text.replace(/^https?:/i, (scheme) => scheme.toLowerCase())
  if (!/^https?:\/\//.test(full)) return no(`An address starts with http:// or https://, such as ${example}.`)
  try {
    if (!/\s/.test(full) && new URL(full).hostname) return yes(full)
  } catch {
    // said below
  }
  return no(`This is not an address. It looks like ${example}.`)
}

/** An address as the browser shows it, without the page that was open. */
function server(text: string, example: string, page: (url: URL) => string): Checked {
  const read = url(text, example)
  if (read.error !== undefined) return read
  const at = new URL(String(read.value))
  const root = page(at)
  return root === at.pathname && !at.search && !at.hash ? read : yes(at.origin + root)
}

function host(text: string): Checked {
  if (/[:/\s]/.test(text))
    return no("Only the address itself, such as 192.168.1.50, without http:// or a port.")
  if (/^[\d.]+$/.test(text)) {
    const parts = text.split(".")
    if (parts.length !== 4 || parts.some((p) => p === "" || Number(p) > 255))
      return no("An IP address is four numbers up to 255, such as 192.168.1.50.")
  }
  return yes(text)
}

const letters = (text: string, what: string): Checked =>
  /^[A-Za-z0-9]+$/.test(text) ? yes(text) : no(`${what} has only letters and digits.`)

function kubeName(text: string): Checked {
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(text)
    ? yes(text)
    : no("A name in Kubernetes has only small letters, digits and dashes.")
}

/** Number text with a dot or a comma. */
export function numberIn(text: string): number | null {
  const plain = text.trim().replace("−", "-").replace(",", ".")
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : null
}

export function checkNumber(text: string, { min, max, unit, path }: Omit<FieldInfo, "kind">): Checked {
  const value = numberIn(text)
  if (value === null) return no("Fill in a number.")
  const whole = !path.startsWith("location.")
  if (whole && !Number.isInteger(value)) return no("Fill in a whole number.")
  const of = (n: number) => (unit === "s" ? `${n} seconds` : unit ? `${n}${unit}` : String(n))
  if (min !== undefined && max !== undefined && (value < min || value > max))
    return no(`Fill in a number from ${min} to ${max}.`)
  if (min !== undefined && value < min)
    return no(`Not less than ${of(min).replace(/^1 seconds/, "1 second")}.`)
  if (max !== undefined && value > max) return no(`Not more than ${of(max)}.`)
  return yes(value)
}

export function checkSecret(raw: string, path: SettingPath): Checked {
  // a password may have a space anywhere, a key that has one was not copied well
  if (path === "qbittorrent.pass") return yes(raw)
  const text = raw.trim()
  return /\s/.test(text) ? no(`A ${secretName(path)} has no spaces in it. Copy it again.`) : yes(text)
}

/** `needed`: the source is on and does not work without it. */
export function check(field: FieldInfo, raw: string, needed = false): Checked {
  const { path } = field
  if (field.kind === "secret") return checkSecret(raw, path)
  if (field.kind === "number") return checkNumber(raw, field)
  const text = raw.trim()
  if (text === "") {
    if (path === "prometheus.service" || /^media\..*\.service$/.test(path)) return yes("auto")
    const never = path === "k8s.kubeconfig" || path.endsWith(".namespace") || path.endsWith(".service")
    return needed || never ? no(emptyText(path, false)) : yes("")
  }
  switch (path) {
    case "jellyfin.url":
      // it can live below a path of its own, and its pages are below /web
      return server(text, "http://192.168.1.10:8096", (at) => at.pathname.replace(/\/web(\/.*)?$/, ""))
    case "homeassistant.url":
      // always at the top of its address
      return server(text, "http://homeassistant.local:8123", (at) => (at.pathname === "/" ? "/" : ""))
    case "bambu.host":
      return host(text)
    case "bambu.serial": {
      const serial = letters(text, "A serial number")
      return "value" in serial ? yes(text.toUpperCase()) : serial
    }
    case "spotify.client_id":
      return letters(text, "A client ID")
    case "electricity.zone": {
      const zone = text.toUpperCase()
      return /^[A-Z]{2,3}(-[A-Z0-9]+)*$/.test(zone)
        ? yes(zone)
        : no("A zone is a short code, such as NL, BE or DK-DK1.")
    }
    case "k8s.kubeconfig":
      return /^(~\/|\/)\S/.test(text)
        ? yes(text)
        : no("A path on the Pi starts with / or ~/, such as ~/k8s-monitor.yaml.")
  }
  if (path.endsWith(".namespace") || path.endsWith(".service")) return kubeName(text)
  return yes(text)
}

/** One entry of a list. */
export function checkEntry(path: SettingPath, raw: string, list: string[]): Checked {
  let text = raw.trim()
  if (path === "github.ci_repos") {
    text = text.replace(/^(https?:\/\/)?(www\.)?github\.com\//, "").replace(/(\.git)?\/*$/, "")
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(text))
      return no("Fill in the owner and the name, such as SilkePilon/RackScreen.")
  } else if (/\s/.test(text)) return no("The name of an alert has no spaces.")
  return list.includes(text) ? no("It is in the list already.") : yes(text)
}

/** What a source cannot do without, in the order of its form. */
export function neededBy(id: SourceId, config: Config): SettingPath[] {
  switch (id) {
    case "electricity":
      return ["electricity.token", "electricity.zone"]
    case "jellyfin":
      return ["jellyfin.url", "jellyfin.api_key"]
    case "spotify":
      return ["spotify.client_id"]
    case "bambu":
      return config.bambu.mode === "lan"
        ? ["bambu.host", "bambu.serial", "bambu.access_code"]
        : ["bambu.serial"]
    case "homeassistant":
      return ["homeassistant.url", "homeassistant.token"]
    case "github":
      return ["github.token"]
    case "ai-models":
      return ["ai_models.api_key"]
    default:
      return []
  }
}

/** The needed settings that are still empty. */
export function missing(
  paths: SettingPath[],
  config: Config,
  secrets: Partial<Record<SecretPath, boolean>>
): SettingPath[] {
  return paths.filter((path) =>
    path in secrets ? !secrets[path as SecretPath] : String(getAt(config, path) ?? "").trim() === ""
  )
}
