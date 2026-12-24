import { CircleCheck, ChevronDown, LoaderCircle, TriangleAlert } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useLocation, useNavigate } from "react-router"

import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Anchor, useEditable, WithoutAnchor } from "@/components/Field/Field"
import { Disc } from "@/components/Disc/Disc"
import { placeOf, settingOf, sources, type SettingPath } from "@/data/catalog"
import { useConfig, useSecret } from "@/data/changes"
import { useStatus } from "@/data/queries"
import { hit } from "@/data/trouble"
import type { SecretPath, SourceStatus } from "@/data/types"
import { BambuLogin } from "./Bambu"
import { screenNames } from "./disconnect"
import { lostEntity, roleOf } from "./entities"
import { Entities, EntityIdField, RemoveEntity } from "./Entities"
import { Field } from "./Field"
import { LocationFields } from "./Location"
import type { Phase } from "./phases"
import { SenNeeds, Settings } from "./Settings"
import { newClientId, SpotifyLogin } from "./Spotify"
import { Story, useFeeds } from "./Story"
import styles from "./Sources.module.css"

const FIELDS = new Map(sources.flatMap((s) => s.fields.map((f) => [f.path, f])))

interface Props {
  source: SourceStatus
  phase: Phase
  open: boolean
  onToggle: () => void
  onTry: () => void
}

/** Something does not work: what, what to do, and the one thing to change right here. */
export function Problem({ source, phase, open, onToggle, onTry }: Props) {
  const { id, name, problem, fix } = source
  const { data: status } = useStatus()
  const { all, on } = useFeeds(id)
  const reduced = useReducedMotion()
  const editable = useEditable()
  const { hash } = useLocation()

  const { homeassistant } = useConfig()
  const lost = source.field === "homeassistant.entities" && lostEntity(problem, homeassistant.entities ?? [])
  const without = lost ? (role: string) => role === roleOf(lost) : hit(source, status?.links ?? [])
  const dark = all.filter((w) => without(w.id))
  const touched = dark.filter((w) => on.has(w.id))
  const face = touched[0] ?? dark[0] ?? all[0]
  const login = source.field === null && /^log in/i.test(fix ?? "")
  const field = source.field ? settingOf(source.field) : null
  // the setting that the link names is on the panel already
  const expanded = open && !(hash && field && hash === `#${placeOf(field)?.anchor}`)
  const names = touched.map((w) => w.name)
  const lacks =
    names.length === 0
      ? null
      : names.length > 2
        ? `${names[0]}, ${names[1]} and ${names.length - 2} more get no data.`
        : `${names.join(" and ")} on ${screenNames([...new Set(touched.flatMap((w) => on.get(w.id)!))].sort())} ${names.length > 1 ? "get" : "gets"} no data.`

  return (
    <article id={`source-${id}`} className={styles.problem} data-phase={phase} aria-label={name}>
      <div className={styles.top} data-login={login ? id : undefined}>
        {face && <Disc widget={face.id} size="var(--face)" className={styles.face} />}
        <div className={styles.what}>
          <h3>{name}</h3>
          <p className={styles.line} role="status">
            {phase === "problem" ? (
              <>
                <TriangleAlert size={18} strokeWidth={1.75} aria-hidden="true" />
                {problem ?? `${name} does not answer.`}
              </>
            ) : phase === "trying" ? (
              <>
                <LoaderCircle className={styles.spin} size={18} strokeWidth={1.75} aria-hidden="true" />
                Trying again
              </>
            ) : (
              <>
                <CircleCheck size={18} strokeWidth={1.75} aria-hidden="true" />
                Connected
              </>
            )}
          </p>
          {phase === "problem" && fix && <p>{fix}</p>}
          {phase === "problem" && lacks && <p className={styles.lacks}>{lacks}</p>}
        </div>
        {phase !== "done" && (
          <div className={styles.fix}>
            <fieldset disabled={!editable}>
              <Fix source={source} field={field} login={login} onTry={onTry} />
            </fieldset>
          </div>
        )}
      </div>
      {phase !== "done" && (
        <button type="button" className={styles.all} aria-expanded={expanded} onClick={onToggle}>
          {expanded ? "Fewer settings" : "All settings"}
          <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
      <AnimatePresence initial={false}>
        {expanded && phase !== "done" && (
          <motion.div
            className={styles.body}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
          >
            <div className={styles.open}>
              <Story source={id} />
              <Settings source={source} omit={field} bare={login} onTry={onTry} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </article>
  )
}

interface FixProps {
  source: SourceStatus
  field: SettingPath | null
  login: boolean
  onTry: () => void
}
function Fix({ source, field, login, onTry }: FixProps) {
  const navigate = useNavigate()
  if (login)
    return source.id === "spotify" ? (
      <ol className={styles.login}>
        <SpotifyLogin onDone={onTry} />
      </ol>
    ) : (
      <BambuLogin onDone={onTry} />
    )
  if (field === null) return null
  if (field.startsWith("power."))
    return <Button onClick={() => void navigate(`/power#${placeOf(field)?.anchor ?? ""}`)}>Open Power</Button>
  if (source.id === "sen") return <SenNeeds onTry={onTry} />
  if (field === "location.lat") return <LocationFields onSaved={onTry} />
  if (field === "homeassistant.entities") return <LostEntity problem={source.problem} onTry={onTry} />
  return <OneField path={field} onTry={onTry} />
}

function OneField({ path, onTry }: { path: SettingPath; onTry: () => void }) {
  // a key that is there but refused has to be another one
  const again = useSecret(path as SecretPath)
  return (
    <Field
      key={path}
      field={FIELDS.get(path)!}
      needed
      again={again}
      onSaved={path === "spotify.client_id" ? () => (newClientId(), onTry()) : onTry}
    />
  )
}

function LostEntity({ problem, onTry }: { problem: string | null; onTry: () => void }) {
  const { homeassistant } = useConfig()
  const entity = lostEntity(problem, homeassistant.entities ?? [])
  return (
    <Anchor path="homeassistant.entities">
      {entity ? (
        <div className={styles.entity}>
          <EntityIdField key={entity.name} entity={entity} onSaved={onTry} />
          <RemoveEntity entity={entity} onRemoved={onTry} />
        </div>
      ) : (
        <WithoutAnchor paths={[]}>
          <Entities />
        </WithoutAnchor>
      )}
    </Anchor>
  )
}
