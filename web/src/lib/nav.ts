import type { LucideIcon } from "lucide-react"
import {
  BatteryChargingIcon,
  BoxesIcon,
  CloudSunIcon,
  CrosshairIcon,
  FilmIcon,
  HouseIcon,
  GitBranchIcon,
  ImagePlayIcon,
  LayoutGridIcon,
  MonitorIcon,
  MusicIcon,
  NetworkIcon,
  ScrollTextIcon,
  SparklesIcon,
  SunMoonIcon,
  WrenchIcon,
  ZapIcon,
} from "lucide-react"

export interface Page {
  path: string
  title: string
  /** Breadcrumb parent and sidebar group label. */
  group: "RackScreen" | "Integrations" | "Connections" | "Maintenance"
  icon: LucideIcon
  /** Extra words the command palette matches. */
  keywords?: string
}

export const PAGES: Page[] = [
  {
    path: "/",
    title: "Overview",
    group: "RackScreen",
    icon: LayoutGridIcon,
    keywords: "home live panels dashboard status",
  },
  {
    path: "/screens",
    title: "Screens",
    group: "RackScreen",
    icon: MonitorIcon,
    keywords: "roles cycle presets order",
  },
  {
    path: "/calibrate",
    title: "Calibrate",
    group: "RackScreen",
    icon: CrosshairIcon,
    keywords: "rotate mirror spi pins test pattern identify",
  },
  {
    path: "/display",
    title: "Display",
    group: "RackScreen",
    icon: SunMoonIcon,
    keywords: "brightness fps night thresholds",
  },
  {
    path: "/power",
    title: "Power",
    group: "RackScreen",
    icon: BatteryChargingIcon,
    keywords: "ups nut battery shutdown outage fsd truenas",
  },
  {
    path: "/shows",
    title: "Shows",
    group: "RackScreen",
    icon: SparklesIcon,
    keywords: "pixel art animation play",
  },
  {
    path: "/integrations/cluster",
    title: "Cluster",
    group: "Integrations",
    icon: BoxesIcon,
    keywords: "kubernetes prometheus argo qbittorrent kubeconfig",
  },
  {
    path: "/integrations/energy",
    title: "Energy",
    group: "Integrations",
    icon: ZapIcon,
    keywords: "electricity maps power renewable",
  },
  {
    path: "/integrations/sky",
    title: "Sky",
    group: "Integrations",
    icon: CloudSunIcon,
    keywords: "location weather rain iss",
  },
  {
    path: "/integrations/media",
    title: "Media & Jellyfin",
    group: "Integrations",
    icon: FilmIcon,
    keywords: "radarr sonarr lidarr arr jellyfin",
  },
  {
    path: "/integrations/home",
    title: "Home & printer",
    group: "Integrations",
    icon: HouseIcon,
    keywords: "home assistant hass bambu lab 3d printer entity sensor",
  },
  {
    path: "/integrations/spotify",
    title: "Spotify",
    group: "Integrations",
    icon: MusicIcon,
    keywords: "music login now playing",
  },
  {
    path: "/integrations/github",
    title: "GitHub",
    group: "Integrations",
    icon: GitBranchIcon,
    keywords: "token ci contributions",
  },
  {
    path: "/integrations/ai-models",
    title: "AI Models",
    group: "Integrations",
    icon: SparklesIcon,
    keywords: "artificial analysis ai llm models leaderboard benchmark",
  },
  {
    path: "/integrations/gifs",
    title: "GIFs",
    group: "Integrations",
    icon: ImagePlayIcon,
    keywords: "giphy tenor animation memory ram",
  },
  {
    path: "/connections/tailscale",
    title: "Tailscale",
    group: "Connections",
    icon: NetworkIcon,
    keywords: "vpn remote access tailnet magicdns ssh https serve wireguard",
  },
  {
    path: "/logs",
    title: "Logs",
    group: "Maintenance",
    icon: ScrollTextIcon,
    keywords: "journal stream errors",
  },
  {
    path: "/system",
    title: "System",
    group: "Maintenance",
    icon: WrenchIcon,
    keywords: "update version password yaml backup restart cpu memory disk temperature voltage",
  },
]

export function pageFor(pathname: string): Page | undefined {
  return PAGES.find((p) => p.path === pathname)
}
