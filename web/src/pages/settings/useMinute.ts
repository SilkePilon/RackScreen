import { piNow } from "@/data/api"
import { useTicked } from "@/data/clock"
import { useStatus } from "@/data/queries"
import { minuteAt } from "./night"

/** Minutes since midnight where the Pi is, which can be another place than where the browser is. */
export function useMinute(): number {
  const offset = useStatus().data?.utc_offset_secs
  return useTicked(() => minuteAt(piNow(), offset ?? -60 * new Date().getTimezoneOffset()))
}
