// What the Pi says, one hook per endpoint. The config is in data/changes.ts,
// what plays in data/play.ts.

import { useInfiniteQuery, useQuery } from "@tanstack/react-query"

import { api } from "./api"
import { checkRev } from "./changes"
import { report } from "./clock"
import { keys } from "./query-client"
import { rememberShow } from "./recent-shows"
import type { GifRating } from "./types"

export const useAuth = () => useQuery({ queryKey: keys.auth, queryFn: api.auth, retry: false })
export const useInfo = () => useQuery({ queryKey: keys.info, queryFn: api.info, staleTime: 60_000 })
async function fetchStatus() {
  const status = await api.status()
  report(status, performance.now())
  checkRev(status)
  if (status.play?.kind === "show") rememberShow(status.play.id)
  return status
}
/** The rack now, asked every second. Markers and seconds come from data/clock.ts. */
export const useStatus = () =>
  useQuery({
    queryKey: keys.status,
    queryFn: fetchStatus,
    refetchInterval: 1000,
    refetchIntervalInBackground: false,
    retry: false,
    staleTime: 0,
  })

// CPU usage of the last ~2 minutes, kept across visits to a page.
const CPU_HISTORY = 25
const cpuHistory: { at: number; pct: number }[] = []
export const getCpuHistory = () => cpuHistory.slice()
async function fetchSystem() {
  const s = await api.system()
  if (s.cpu.usage_pct !== null) {
    cpuHistory.push({ at: Date.now(), pct: s.cpu.usage_pct })
    while (cpuHistory.length > CPU_HISTORY || (cpuHistory.length && Date.now() - cpuHistory[0].at > 130_000))
      cpuHistory.shift()
  }
  return s
}

export const useSystem = () =>
  useQuery({
    queryKey: keys.system,
    queryFn: fetchSystem,
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    staleTime: 0,
  })
export const useGifMemory = () =>
  useQuery({
    queryKey: keys.gifMemory,
    queryFn: api.gifMemory,
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
    staleTime: 0,
  })
/** The widgets as the API knows them; `widgets()` in data/catalog.ts names them for people. */
export const useRoles = () =>
  useQuery({ queryKey: keys.roles, queryFn: api.roles, staleTime: 30_000, refetchInterval: 30_000 })
export const useShows = () => useQuery({ queryKey: keys.shows, queryFn: api.shows, staleTime: Infinity })
export const useSources = () =>
  useQuery({ queryKey: keys.sources, queryFn: api.sources, refetchInterval: 5000, staleTime: 0 })
export const useHistory = () =>
  useQuery({ queryKey: keys.history, queryFn: api.history, refetchInterval: 60_000 })
export const useGifProviders = () => useQuery({ queryKey: keys.gifProviders, queryFn: api.gifProviders })
/** What GIPHY has for some words, or what is popular now without any, page by page. */
export const useGifSearch = (words: string, rating: GifRating, enabled: boolean) =>
  useInfiniteQuery({
    // an answer belongs to its own words, so a late one never replaces a newer one
    queryKey: [...keys.gifSearch, rating, words],
    queryFn: ({ pageParam }) =>
      words ? api.gifSearch("giphy", words, pageParam) : api.gifTrending("giphy", pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
  })
/** Words that many people search for now. */
export const useGifTerms = (enabled: boolean) =>
  useQuery({
    queryKey: keys.gifTerms,
    queryFn: () => api.gifTrendingTerms("giphy"),
    enabled,
    retry: false,
    staleTime: 60 * 60_000,
  })
export const useBambu = (enabled = true) => useQuery({ queryKey: keys.bambu, queryFn: api.bambu, enabled })
export const useBambuPrinters = (enabled: boolean) =>
  useQuery({ queryKey: keys.bambuPrinters, queryFn: api.bambuPrinters, enabled, staleTime: 60_000 })
/** `null` asks nothing. */
export const useHaEntity = (ask: { entity: string; attribute?: string; unit?: string } | null) =>
  useQuery({
    queryKey: [...keys.haEntity, ask?.entity, ask?.attribute ?? "", ask?.unit ?? ""],
    queryFn: () => api.haEntity(ask!.entity, ask!.attribute, ask!.unit),
    enabled: ask !== null,
    refetchInterval: 15_000,
    retry: false,
    staleTime: 5000,
  })

export const useSpotify = (enabled = true) =>
  useQuery({ queryKey: keys.spotify, queryFn: api.spotify, refetchInterval: 5000, enabled })
export const useUpdate = () =>
  useQuery({
    queryKey: keys.update,
    queryFn: () => api.update(),
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data?.job.state === "running" ? 1000 : 5 * 60_000),
  })

/** Tailscale; `every` ms polling (false: none, for pages that only peek). */
export const useTailscale = (every: number | false = false) =>
  useQuery({
    queryKey: keys.tailscale,
    queryFn: api.tailscale,
    refetchInterval: every,
    refetchIntervalInBackground: false,
    staleTime: every === false ? 60_000 : 0,
  })
/** Asked again while it runs, also when it was started before this page was opened. */
export const useTailscaleSetup = (started: boolean) =>
  useQuery({
    queryKey: keys.tailscaleSetup,
    queryFn: api.tailscaleSetupJob,
    refetchInterval: (q) => (started || q.state.data?.state === "running" ? 1000 : false),
    staleTime: 0,
  })

export const usePower = () =>
  useQuery({ queryKey: keys.power, queryFn: api.power, refetchInterval: 2000, retry: false })
export const usePowerHistory = () =>
  useQuery({ queryKey: keys.powerHistory, queryFn: () => api.powerHistory(300), refetchInterval: 10_000 })
export const usePowerSetup = () => useQuery({ queryKey: keys.powerSetup, queryFn: api.powerSetup })
