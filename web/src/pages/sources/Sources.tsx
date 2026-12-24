import { useParams } from "react-router"

import { Page } from "@/components/Page/Page"
import { sources } from "@/data/catalog"

export default function Sources() {
  const { id } = useParams()
  return <Page title={sources.find((s) => s.id === id)?.name ?? "Sources"} />
}
