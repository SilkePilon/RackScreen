import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/arc/button/button"
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog"
import { leave, useAsked } from "./asking"
import styles from "./AskDialog.module.css"

/** The question of `ask()`. One for the whole page. */
export function AskDialog() {
  const asked = useAsked()
  const from = useRef<HTMLElement | null>(null)
  const stay = useRef<HTMLButtonElement>(null)
  useEffect(() => leave, [])
  // its words stay while it leaves
  const [last, setLast] = useState(asked)
  if (asked && asked !== last) setLast(asked)
  const question = (asked ?? last)?.question
  return (
    <Dialog open={asked !== null} onOpenChange={(open) => !open && asked?.answer(false)}>
      {question && (
        <DialogContent
          title={question.title}
          description={question.text}
          onOpenAutoFocus={(e) => {
            from.current = asked?.from ?? null
            // Enter does no harm
            e.preventDefault()
            stay.current?.focus()
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            from.current?.focus({ preventScroll: true })
          }}
        >
          <div className={styles.actions}>
            <Button variant={question.danger ? "danger" : "primary"} onClick={() => asked?.answer(true)}>
              {question.go}
            </Button>
            <Button ref={stay} variant="ghost" onClick={() => asked?.answer(false)}>
              Leave it as it is
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}
