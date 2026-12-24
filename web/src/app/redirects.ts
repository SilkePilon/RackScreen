import { placeOf } from "@/data/catalog"

/** Where the pages of the old UI went, so bookmarks keep working. */
export const REDIRECTS: Record<string, string> = {
  "/integrations/cluster": "/sources/kubernetes",
  "/integrations/energy": "/sources/electricity",
  "/integrations/sky": "/sources/weather",
  "/integrations/home": "/sources/homeassistant",
  "/integrations/media": "/sources/downloads",
  "/integrations/spotify": "/sources/spotify",
  "/integrations/github": "/sources/github",
  "/integrations/ai-models": "/sources/ai-models",
  "/integrations/gifs": "/shows",
  "/integrations/*": "/sources",
  "/display": "/settings",
  "/system": "/settings",
  "/connections/tailscale": "/settings",
  "/calibrate": "/settings/advanced/calibration",
  "/logs": "/settings/advanced/logs",
}

/** The new address of an old one, with the setting that it names, if there is one. */
export function moved(to: string, search: string, hash: string): string {
  let id = hash.slice(1)
  try {
    id = decodeURIComponent(id)
  } catch {
    // not a name of ours
  }
  if (id === "update") return `/settings${search}#updates`
  const place = placeOf(id)
  return place ? `${place.page}${search}#${place.anchor}` : `${to}${search}${hash}`
}
