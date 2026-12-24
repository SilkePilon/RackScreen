import { piNow } from "@/data/api"
import { useTicked } from "@/data/clock"

/** Minutes since midnight. It moves once a minute. */
export const useMinute = (): number =>
  useTicked(() => {
    const now = new Date(piNow() * 1000)
    return now.getHours() * 60 + now.getMinutes()
  })
