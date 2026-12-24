// What gets in the way of a shutdown without being a setting of it: a restart
// of the service ends a run, and another kubeconfig takes the cluster from it.

import { ask, Kept, type Question } from "@/components/Ask/asking"
import { api } from "./api"
import { overlaps, type Path } from "./path"
import { keys, queryClient } from "./query-client"
import type { PowerStatus } from "./types"

export type Risk = "restart" | "cluster"

/** What a change of these settings does to an outage or a run. */
export function risksOf(paths: Path[]): Risk[] {
  const some = (part: Path) => paths.some((p) => overlaps(p, part))
  return [
    ...(some("web") ? ["restart" as const] : []),
    ...(some("k8s.kubeconfig") ? ["cluster" as const] : []),
  ]
}

export function askSteady(risk: Risk, status: PowerStatus | null): Question | null {
  if (!status) return null
  const { state, ups } = status
  const out = ups?.on_battery === true
  const idle = state.state === "idle" || state.state === "on_battery"
  if (!out && idle) return null
  const title = risk === "restart" ? "Restart RackScreen now?" : "Change the cluster now?"
  const go = risk === "restart" ? "Restart anyway" : "Change it anyway"
  const real = "kind" in state && state.kind === "real"
  if (!idle) {
    const run = real ? "A shutdown" : "A run"
    return risk === "restart"
      ? {
          title,
          text: real
            ? "A shutdown is going on. The restart stops it, and the apps can come back while the battery runs down."
            : "A run is going on. The restart stops it.",
          go,
          danger: true,
        }
      : {
          title,
          text: `${run} is going on, and it needs the cluster. With another kubeconfig it may not reach the apps any more.`,
          go,
          danger: true,
        }
  }
  return risk === "restart"
    ? {
        title,
        text: "The power is out. After the restart RackScreen counts the time on battery from zero again.",
        go,
        danger: true,
      }
    : {
        title,
        text: "The power is out. The shutdown uses this kubeconfig to stop the apps, so a wrong one leaves them running until the machines power off.",
        go,
        danger: true,
      }
}

const PATIENCE_MS = 1500

/** What the Pi says about the power at this moment. Null when it does not say in time. */
const powerNow = (): Promise<PowerStatus | null> =>
  Promise.race([
    queryClient
      .fetchQuery({ queryKey: keys.power, queryFn: api.power, staleTime: 1000, retry: false })
      .catch(() => null),
    new Promise<null>((resolve) => setTimeout(resolve, PATIENCE_MS, null)),
  ])

/** Asks when it gets in the way of an outage or a run. Throws `Kept` when someone leaves it. */
export async function steady(risks: Risk[]): Promise<void> {
  for (const risk of risks) {
    const question = askSteady(risk, await powerNow())
    if (question && !(await ask(question))) throw new Kept()
  }
}
