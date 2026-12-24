import { Suspense, useEffect, useRef, useState } from "react"
import { Outlet, ScrollRestoration, useLocation } from "react-router"

import { Loading, Offline } from "@/components/States/States"
import { ThemeSwitch } from "@/components/ThemeSwitch/ThemeSwitch"
import { ApiError, errorMessage } from "@/data/api"
import { useConfigQuery } from "@/data/changes"
import { keys, queryClient } from "@/data/query-client"
import { Dock } from "./Dock"
import { useLost } from "./lost"
import { pageOf } from "./pages"
import { useArrival } from "./place"
import styles from "./Shell.module.css"

/** What is around every page. The pages can count on the config being there. */
export function Shell() {
  const config = useConfigQuery()
  const lost = useLost()
  const page = pageOf(useLocation().pathname)
  const main = useRef<HTMLElement>(null)
  useArrival(main)
  // once the Pi answers again, everything is asked anew
  useEffect(() => {
    if (!lost) return
    // but not the login: a new link ends the one that somebody is in the middle of
    const predicate = ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[0] !== keys.spotifyLogin[0]
    return () => void queryClient.invalidateQueries({ predicate })
  }, [lost])
  const loading = <Loading shape={page === "home" || page === "screens" ? "rack" : "rows"} />
  return (
    <>
      <main ref={main} tabIndex={-1} className={styles.main} data-lost={lost || undefined}>
        {/* before the page, so a disc is measured where the page will stand */}
        <ScrollRestoration />
        {page !== "shows" && <ThemeSwitch />}
        <div className={styles.page}>
          {config.data ? (
            <Suspense fallback={loading}>
              <Outlet />
            </Suspense>
          ) : config.errorUpdateCount > 0 ? (
            <FirstContact error={config.error} retry={config.refetch} />
          ) : (
            loading
          )}
        </div>
      </main>
      {config.data && <Dock />}
    </>
  )
}

/** Until the first answer. It is asked again every few seconds; the button is for people in a hurry. */
function FirstContact({ error, retry }: { error: unknown; retry: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  // only a wrong answer has a reason of its own; between two tries there is no error at all
  const answered = error instanceof ApiError && !error.unreachable
  return (
    <Offline
      reason={answered ? `The Pi says: ${errorMessage(error)}` : undefined}
      busy={busy}
      onRetry={() => {
        setBusy(true)
        void retry().finally(() => setBusy(false))
      }}
    />
  )
}
