import { useState } from "react"

import { Button } from "@/components/arc/button/button"
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog"
import { SwitchRow } from "@/components/Field/Field"
import { Disc } from "@/components/Disc/Disc"
import { api, errorMessage } from "@/data/api"
import { useWidgetOf } from "@/data/catalog"
import { change, failure, useConfig } from "@/data/changes"
import { keys, queryClient } from "@/data/query-client"
import type { SourceId, SourceStatus } from "@/data/types"
import { screenNames } from "@/data/words"
import { disconnected, ONLY_CLEARS, onScreens } from "./disconnect"
import styles from "./Settings.module.css"

/** What "clear" takes away, in the words of the page. */
const CLEARS: Partial<Record<SourceId, string>> = {
  electricity: "Removes the token from the Pi.",
  downloads: "Removes the keys and the password from the Pi.",
  jellyfin: "Removes the address and the key from the Pi.",
  spotify: "Logs out, and removes the client ID from the Pi.",
  bambu: "Logs out, and removes the printer and its access code from the Pi.",
  homeassistant: "Removes the address and the token from the Pi. Your entities stay.",
  github: "Removes the token from the Pi.",
  "ai-models": "Removes the key from the Pi.",
}

/** Disconnect, with what stops working on the rack before it happens. */
export function Disconnect({ source: { id, name, widgets } }: { source: SourceStatus }) {
  const config = useConfig()
  const widgetOf = useWidgetOf()
  const [open, setOpen] = useState(false)
  const [clear, setClear] = useState(false)
  // Sen only knows day from night with the ISS and the location
  const lost = onScreens(id === "weather" ? [...widgets, "sen"] : widgets, config)
  const only = ONLY_CLEARS.includes(id)
  const go = async () => {
    setOpen(false)
    try {
      await change({ text: `${name} disconnected`, set: disconnected(id, clear) })
      if (!clear) return
      if (id === "spotify") await api.spotifyLogout()
      if (id === "bambu") await api.bambuLogout()
      for (const queryKey of [keys.spotify, keys.bambu, keys.sources])
        void queryClient.invalidateQueries({ queryKey })
    } catch (e) {
      failure(errorMessage(e))
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setClear(false)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary">Disconnect</Button>
      </DialogTrigger>
      <DialogContent
        title={`Disconnect ${name}?`}
        description={
          id === "gif-search"
            ? "Searching for GIFs stops. The GIFs you saved stay, and keep playing."
            : lost.length
              ? "These widgets get no new data. They stay in the loops until you take them out."
              : "None of its widgets is on a screen."
        }
      >
        <div className={styles.disconnect}>
          {id !== "gif-search" && lost.length > 0 && (
            <ul>
              {lost.map(({ role, screens }) => (
                <li key={role}>
                  <Disc widget={role} size={40} />
                  <span>
                    <b>{widgetOf(role).name}</b>
                    <small>{screenNames(screens)}</small>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {only ? (
            <p>
              {id === "weather"
                ? "This clears the location of the rack."
                : "This removes the keys from the Pi. There is no undo for that."}
            </p>
          ) : (
            <SwitchRow
              label="Clear its settings too"
              hint={clear ? `${CLEARS[id]} There is no undo for that.` : CLEARS[id]}
              checked={clear}
              onChange={setClear}
            />
          )}
          <div className={styles.actions}>
            <Button variant="danger" onClick={() => void go()}>
              Disconnect
            </Button>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
