// The code of each page, loaded when it is opened, or a moment before: when
// its link is pointed at.

export const pages = {
  home: () => import("@/pages/home/Home"),
  screens: () => import("@/pages/screens/Screens"),
  shows: () => import("@/pages/shows/Shows"),
  sources: () => import("@/pages/sources/Sources"),
  power: () => import("@/pages/power/Power"),
  settings: () => import("@/pages/settings/Settings"),
  advanced: () => import("@/pages/advanced/Advanced"),
}
export type PageId = keyof typeof pages

/** The page of a path. `/sources/spotify` is a place on Sources, not a page of its own. */
export function pageOf(pathname: string): PageId | null {
  if (pathname === "/") return "home"
  if (pathname.startsWith("/settings/advanced")) return "advanced"
  const first = pathname.split("/")[1]
  return first !== "home" && first !== "advanced" && Object.hasOwn(pages, first) ? (first as PageId) : null
}

/** A failed load says so when the page is opened. */
export const preload = (page: PageId) => void pages[page]().catch(() => {})
