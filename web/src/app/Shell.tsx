import { Suspense } from "react"
import { Outlet } from "react-router"

import { Button } from "@/components/arc/button/button"
import { EmptyState } from "@/components/arc/empty-state/empty-state"
import { useConfigQuery } from "@/data/changes"
import styles from "./Shell.module.css"

/** What is around every page. The pages can count on the config being there. */
export function Shell() {
  const config = useConfigQuery()
  return (
    <main className={styles.main}>
      {config.data ? (
        <Suspense>
          <Outlet />
        </Suspense>
      ) : config.isError ? (
        <div className={styles.center}>
          <EmptyState
            title="RackScreen does not answer"
            description="Check that the Pi is on and in the same network."
            action={
              <Button loading={config.isFetching} onClick={() => void config.refetch()}>
                Try again
              </Button>
            }
          />
        </div>
      ) : null}
    </main>
  )
}
