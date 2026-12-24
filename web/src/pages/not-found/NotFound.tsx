import { useNavigate } from "react-router"

import { Button } from "@/components/arc/button/button"
import { WholePage } from "@/components/States/States"

export default function NotFound() {
  const navigate = useNavigate()
  return (
    <WholePage
      faces="404"
      title="This page does not exist"
      description="The link may be old, or have a typing error in it."
      action={<Button onClick={() => void navigate("/")}>Go to Home</Button>}
    />
  )
}
