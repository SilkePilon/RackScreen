export type Switch =
  "offline" | "stopped" | "readonly" | "empty" | "attention" | "trouble" | "battery" | "login"

const on = new Set((new URLSearchParams(location.search).get("mock") ?? "").split(","))

/** Whether `?mock=` names this state. */
export const mockHas = (name: Switch): boolean => on.has(name)
