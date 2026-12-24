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
