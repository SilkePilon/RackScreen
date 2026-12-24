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
  // shows and GIFs
  | "gifs"
  | "full"
  | "nokey"
  // the Pi itself and its version
  | "update"
  | "updatefails"
  | "updatesame"
  | "norelease"
  | "noself"
  | "undervolt"
  | "nosystem"
  | "wrongpins"

const on = new Set((new URLSearchParams(location.search).get("mock") ?? "").split(","))

// these had their own name in the address before
for (const name of ["update", "undervolt"]) if (new URLSearchParams(location.search).has(name)) on.add(name)
if (new URLSearchParams(location.search).has("nogifkeys")) on.add("nokey")

/** Whether `?mock=` names this state. */
export const mockHas = (name: Switch): boolean => on.has(name)
