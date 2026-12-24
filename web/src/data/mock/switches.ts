export type Switch =
  | "offline"
  | "stopped"
  | "readonly"
  | "empty"
  | "attention"
  | "trouble"
  | "login"
  // the UPS and the shutdown, in mock/power.ts
  | "battery"
  | "armed"
  | "off"
  | "shutdown"
  | "signal"
  | "nosignal"
  | "back"
  | "failed"
  | "tight"
  | "noups"
  | "nosetup"
  | "nopassword"

const on = new Set((new URLSearchParams(location.search).get("mock") ?? "").split(","))

/** Whether `?mock=` names this state. */
export const mockHas = (name: Switch): boolean => on.has(name)
