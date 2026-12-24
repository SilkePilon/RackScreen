// The only way to change the config. A change shows at once, is sent after the
// ones before it, and can be undone; the config in the query cache always
// holds the local edits too.

import { useCallback, useSyncExternalStore } from "react"
import { useQuery } from "@tanstack/react-query"

import { api } from "./api"
import { EditQueue, type Edit, type Tray } from "./edit-queue"
import { getAt, type Path } from "./path"
import { keys, queryClient } from "./query-client"
import { followRestart, serviceBack } from "./restart"
import type { Config, ConfigResponse, SaveResponse, SecretPath, Status } from "./types"

export type { Edit, Path, Tray }

const queue = new EditQueue({
  send: async (body) => {
    await serviceBack()
    return api.patchConfig(body)
  },
  show: (state) => queryClient.setQueryData(keys.config, state),
  saved: (answer, before) => {
    for (const queryKey of [keys.roles, keys.sources, keys.yaml])
      void queryClient.invalidateQueries({ queryKey })
    if (answer.apply === "process") void followRestart(answer, before, () => queue.settled())
  },
})

if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (e) => {
    if (!queue.idle) e.preventDefault()
  })

/** Loads the config; asks again when a change was saved while the answer was on its way. */
async function load(): Promise<ConfigResponse> {
  const shows = await queryClient.ensureQueryData({ queryKey: keys.shows, queryFn: api.shows, retry: false })
  for (;;) {
    const version = queue.version
    const state = await api.config()
    if (version === queue.version)
      return queue.adopt(
        state,
        shows.map((s) => s.id)
      )
  }
}
const configQuery = { queryKey: keys.config, queryFn: load, staleTime: Infinity }

/** For the page states around the app: pages below them can rely on `useConfig`. */
export const useConfigQuery = () =>
  useQuery({
    ...configQuery,
    retry: 1,
    // a Pi that is still starting is found without a press on the button
    refetchInterval: ({ state }) => (state.data ? false : 3000),
  })

/** The status names the config the Pi has; another one than ours means it was changed elsewhere. */
export function checkRev(status: Status) {
  const ours = queryClient.getQueryData<ConfigResponse>(keys.config)?.rev
  if (ours !== undefined && ours !== status.config_rev && queue.idle)
    void queryClient.invalidateQueries({ queryKey: keys.config, exact: true }, { cancelRefetch: false })
}

export const change = (edit: Edit): Promise<void> => queue.change(edit)
export const undo = (): void => queue.undo()
/** Something happened that cannot be undone: "Sen shows now". */
export const notice = (text: string): void => queue.notice(text)
/** Something went wrong outside a config change. */
export const failure = (text: string, retry?: () => void): void => queue.fail(text, retry)
/** The tray's time is over. Does nothing when it says something else by now. */
export const dismiss = (id: number): void => queue.dismiss(id)

/** Puts a whole config file in the place of the stored one. Secrets that are not in it are gone. */
export async function saveYaml(yaml: string): Promise<SaveResponse> {
  await queue.settled()
  await serviceBack()
  const answer = await api.saveYaml(yaml)
  queue.replace(answer)
  return answer
}

const tray = () => queue.tray
export const useTray = (): Tray | null => useSyncExternalStore(queue.subscribe, tray)

function useConfigState<T>(select: (state: ConfigResponse) => T): T {
  const { data, isSuccess } = useQuery({ ...configQuery, select, enabled: false })
  if (!isSuccess && data === undefined) throw new Error("the config is not loaded yet")
  return data as T
}
const config = (state: ConfigResponse) => state.config

/** The config with the local edits. Fields the file leaves out have their default. */
export const useConfig = (): Config => useConfigState(config)

/** The same for an event handler, with the change of a moment ago in it. */
export function configNow(): ConfigResponse {
  const state = queryClient.getQueryData<ConfigResponse>(keys.config)
  if (!state) throw new Error("the config is not loaded yet")
  return state
}

export function useValue<T>(path: Path): T {
  return useConfigState(useCallback((state) => getAt(state.config, path) as T, [path]))
}

/** Whether a secret is set; its value never reaches the browser. */
export function useSecret(path: SecretPath): boolean {
  return useConfigState(useCallback((state) => state.secrets[path] ?? false, [path]))
}
