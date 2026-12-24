import { useEffect, useState } from "react"

import styles from "./Qr.module.css"

interface Code {
  text: string
  size: number
  path: string
}

/** A link for the camera of a phone. Black on white in both themes, or a camera does not read it. */
export function Qr({ text, label, size = 200 }: { text: string; label: string; size?: number }) {
  const [code, setCode] = useState<Code | null>(null)
  useEffect(() => {
    let gone = false
    void import("qrcode").then(({ create }) => {
      if (gone) return
      const { modules } = create(text, { errorCorrectionLevel: "L" })
      const { size, data } = modules
      let path = ""
      data.forEach((on, i) => {
        if (on) path += `M${i % size} ${Math.floor(i / size)}h1v1h-1z`
      })
      setCode({ text, size, path })
    })
    return () => {
      gone = true
    }
  }, [text])
  const ready = code?.text === text ? code : null
  return (
    <span className={styles.qr} style={{ width: size }} role="img" aria-label={label}>
      {ready && (
        <svg viewBox={`-2 -2 ${ready.size + 4} ${ready.size + 4}`} shapeRendering="crispEdges">
          <path d={ready.path} />
        </svg>
      )}
    </span>
  )
}
