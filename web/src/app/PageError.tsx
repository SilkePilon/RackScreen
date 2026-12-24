import { Button } from "@/components/arc/button/button"
import { WholePage } from "@/components/States/States"

/** A page that broke, or whose code is gone because RackScreen was updated. The dock stays. */
export function PageError() {
  return (
    <WholePage
      title="This page did not open"
      description="RackScreen may have been updated in the meantime. Loading the page again usually helps."
      action={<Button onClick={() => location.reload()}>Load again</Button>}
    />
  )
}
