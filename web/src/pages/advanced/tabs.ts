import { CircleDashed, FileCog, Gauge, ScrollText, Thermometer, type LucideIcon } from "lucide-react"

export interface Tab {
  id: "calibration" | "rendering" | "thresholds" | "configuration" | "logs"
  name: string
  about: string
  icon: LucideIcon
}

export const TABS: Tab[] = [
  {
    id: "calibration",
    name: "Calibration",
    about: "Which way each screen is turned, and how it is wired",
    icon: CircleDashed,
  },
  { id: "rendering", name: "Rendering", about: "How fast the screens get their pictures", icon: Gauge },
  {
    id: "thresholds",
    name: "Thresholds",
    about: "When a widget says that something is hot or busy",
    icon: Thermometer,
  },
  {
    id: "configuration",
    name: "Configuration",
    about: "The config file, the web address and the port",
    icon: FileCog,
  },
  { id: "logs", name: "Logs", about: "What RackScreen writes down while it runs", icon: ScrollText },
]
