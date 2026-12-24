import { QueryClient } from "@tanstack/react-query"

import { ApiError } from "./api"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => {
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) return false
        return count < 2
      },
    },
  },
})

export const keys = {
  auth: ["auth"] as const,
  info: ["info"] as const,
  status: ["status"] as const,
  roles: ["roles"] as const,
  shows: ["shows"] as const,
  sources: ["sources"] as const,
  history: ["history"] as const,
  config: ["config"] as const,
  yaml: ["config", "yaml"] as const,
  spotify: ["spotify"] as const,
  spotifyLogin: ["spotify login"] as const,
  bambu: ["bambu"] as const,
  bambuPrinters: ["bambu", "printers"] as const,
  haEntity: ["homeassistant", "entity"] as const,
  update: ["update"] as const,
  system: ["system"] as const,
  gifMemory: ["gifs", "memory"] as const,
  gifProviders: ["gifs", "providers"] as const,
  gifSearch: ["gifs", "search"] as const,
  gifTerms: ["gifs", "terms"] as const,
  tailscale: ["tailscale"] as const,
  tailscaleSetup: ["tailscale", "setup"] as const,
  power: ["power"] as const,
  powerHistory: ["power", "history"] as const,
  powerSetup: ["power", "setup"] as const,
}
