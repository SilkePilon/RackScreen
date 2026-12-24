import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { CircleAlert, CircleCheck, Download, Upload } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { ask, Kept } from "@/components/Ask"
import { useEditable } from "@/components/Field/Field"
import { api, errorMessage } from "@/data/api"
import { failure, notice, saveYaml } from "@/data/changes"
import { useInfo, useStatus } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import { risksOf, steady } from "@/data/steady"
import { askFile } from "@/pages/power/ask"
import { agreed } from "@/pages/power/live"
import { editFile, useFileEdit } from "./draft"
import { Review, type Proposal } from "./Review"
import { changesBetween, hide } from "./yaml"
import styles from "./Configuration.module.css"
import page from "./Advanced.module.css"

const Editor = lazy(() => import("./Editor"))
const MAX_BYTES = 1_000_000

type Check = { ok: true; text: string } | { ok: false; text: string; line: number | null }

export function File() {
  const { data: info } = useInfo()
  const { data: status } = useStatus()
  const { data, error, refetch } = useQuery({ queryKey: keys.yaml, queryFn: api.yaml, staleTime: 0 })
  const edit = useFileEdit()
  const editable = useEditable()
  const [check, setCheck] = useState<Check | null>(null)
  const [busy, setBusy] = useState<"check" | "save" | "upload" | "download" | null>(null)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  /** Counts up when the text goes back, for an editor without the old one in its history. */
  const [round, setRound] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  // someone else, or another page, changed the config
  const rev = status?.config_rev
  const seen = useRef(rev)
  useEffect(() => {
    if (seen.current !== undefined && rev !== seen.current)
      void queryClient.invalidateQueries({ queryKey: keys.yaml })
    seen.current = rev
  }, [rev])

  const base = edit?.base ?? data?.yaml
  const hidden = useMemo(() => (base === undefined ? null : hide(base)), [base])
  const moved = edit !== null && data !== undefined && data.yaml !== edit.base

  /** The text as the Pi has to get it and what that would do, or null when something is wrong with it. */
  const examine = async (text: string): Promise<Omit<Proposal, "from" | "changes"> | null> => {
    if (!hidden) return null
    const next = hidden.restore(text)
    if ("error" in next) {
      setCheck({ ok: false, text: hidden.scrub(next.error, text), line: next.line })
      return null
    }
    try {
      const answer = await api.validateYaml(next.yaml)
      if (answer.ok) {
        const { apply, power } = answer
        return { yaml: next.yaml, apply, power, scrub: (m) => hidden.scrub(m, next.yaml) }
      }
      setCheck({ ok: false, text: hidden.scrub(answer.error, next.yaml), line: lineOf(answer.error) })
    } catch (e) {
      setCheck({ ok: false, text: hidden.scrub(errorMessage(e), next.yaml), line: null })
    }
    return null
  }

  const validate = async () => {
    setBusy("check")
    const good = await examine(edit?.text ?? hidden?.text ?? "")
    if (good) setCheck({ ok: true, text: WORKS[good.apply] })
    setBusy(null)
  }
  /** Shows what would change against what the Pi has at this moment, and lets someone decide. */
  const propose = async (text: string, from: string | null) => {
    const good = await examine(text)
    if (!good) return
    try {
      const now = await queryClient.fetchQuery({ queryKey: keys.yaml, queryFn: api.yaml, staleTime: 0 })
      const changes = changesBetween(now.yaml, good.yaml)
      if (changes?.length) setProposal({ ...good, from, changes })
      else
        setCheck({
          ok: true,
          text: `${from ?? "The text"} has the same settings as the Pi. Comments and empty lines are not kept, so there is nothing to save.`,
        })
    } catch (e) {
      setCheck({ ok: false, text: errorMessage(e), line: null })
    }
  }
  const save = async () => {
    setBusy("save")
    await propose(edit!.text, null)
    setBusy(null)
  }
  const upload = async (file: globalThis.File) => {
    setBusy("upload")
    setCheck(null)
    if (file.size > MAX_BYTES)
      setCheck({ ok: false, text: `${file.name} is too large for a config file.`, line: null })
    else await propose(await file.text(), file.name)
    setBusy(null)
  }
  const download = async () => {
    const yes = await ask({
      title: "Download the config?",
      text: "The file has every password and token in it, readable for anyone who gets it. Keep it in a safe place.",
      go: "Download",
    })
    if (!yes) return
    setBusy("download")
    try {
      const { yaml } = await api.yaml()
      const a = document.createElement("a")
      a.href = URL.createObjectURL(new Blob([yaml], { type: "application/yaml" }))
      a.download = `rackscreen-${info?.hostname ?? "config"}-${new Date().toISOString().slice(0, 10)}.yaml`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    } catch (e) {
      failure(`Not downloaded. ${errorMessage(e)}`)
    } finally {
      setBusy(null)
    }
  }
  const store = async ({ yaml, from, apply, power, changes }: Proposal) => {
    // while the power is out a file can start a shutdown, or get in its way
    if (!(await agreed(({ cfg, status, course }) => askFile(power, cfg, status, course)))) return
    try {
      await steady([
        ...(apply === "process" ? ["restart" as const] : []),
        ...risksOf(changes.map((c) => c.path)).filter((risk) => risk === "cluster"),
      ])
    } catch (e) {
      if (e instanceof Kept) return
      throw e
    }
    await saveYaml(yaml)
    editFile(null)
    setCheck(null)
    setProposal(null)
    notice(from ? `${from} is the config now` : "The config file is saved")
    void queryClient.invalidateQueries({ queryKey: keys.yaml })
  }

  return (
    <section className={page.section} aria-labelledby="config-file">
      <div className={styles.head}>
        <div>
          <h2 id="config-file">Config file</h2>
          <p className={page.about}>
            {info?.config_path}. It has every setting. Passwords and tokens are dots here; write over the dots
            to change one.
          </p>
        </div>
        <div className={page.actions}>
          <Button
            variant="secondary"
            loading={busy === "download"}
            disabled={busy !== null}
            onClick={() => void download()}
          >
            <Download size={16} strokeWidth={1.75} aria-hidden="true" />
            Download
          </Button>
          <Button
            variant="secondary"
            loading={busy === "upload"}
            disabled={busy !== null || !editable || !hidden}
            onClick={() => input.current?.click()}
          >
            <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
            Upload
          </Button>
          <input
            ref={input}
            type="file"
            hidden
            aria-label="A config file"
            accept=".yaml,.yml,text/yaml,application/yaml"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ""
              if (file) void upload(file)
            }}
          />
        </div>
      </div>
      {base === undefined ? (
        error ? (
          <div className={page.failed}>
            <p>The file could not be read. {errorMessage(error)}</p>
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <div className={styles.waiting}>
            <Skeleton lines={8} />
          </div>
        )
      ) : !hidden ? (
        <div className={page.failed}>
          <p>
            The file is not right YAML, so it is not clear what in it is a password. It is not shown for that
            reason. Correct it on the Pi, or download it.
          </p>
        </div>
      ) : (
        <>
          <Suspense
            fallback={
              <div className={styles.waiting}>
                <Skeleton lines={8} />
              </div>
            }
          >
            <Editor
              key={`${round} ${base}`}
              text={edit?.text ?? hidden.text}
              readOnly={!editable || busy === "save"}
              line={check && !check.ok ? check.line : null}
              onChange={(text) => {
                setCheck(null)
                editFile(text === hidden.text ? null : { base, text })
              }}
            />
          </Suspense>
          <div className={styles.foot}>
            <div role="status">
              {check ? (
                <p className={styles.check} data-ok={check.ok || undefined}>
                  {check.ok ? (
                    <CircleCheck size={16} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
                  )}
                  <span>
                    {!check.ok && check.line !== null && `Line ${check.line}: `}
                    {check.text}
                  </span>
                </p>
              ) : moved ? (
                <p className={styles.check}>
                  <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
                  <span>
                    The config was changed somewhere else after you began. Before it is saved you see what
                    would be different.
                  </span>
                </p>
              ) : (
                <p className={page.quiet}>
                  {edit ? "Not saved yet." : "Comments are not kept when the Pi writes the file."}
                </p>
              )}
            </div>
            <div className={page.actions}>
              {edit && (
                <Button
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => {
                    editFile(null)
                    setCheck(null)
                    setRound(round + 1)
                  }}
                >
                  Undo my changes
                </Button>
              )}
              <Button
                variant="secondary"
                loading={busy === "check"}
                disabled={busy !== null}
                onClick={() => void validate()}
              >
                Check it
              </Button>
              <Button
                loading={busy === "save"}
                disabled={!edit || busy !== null || !editable}
                onClick={() => void save()}
              >
                Look at the changes
              </Button>
            </div>
          </div>
        </>
      )}
      <Review proposal={proposal} moved={moved} onClose={() => setProposal(null)} onSave={store} />
    </section>
  )
}

const WORKS = {
  none: "This works.",
  live: "This works. The screens keep running when it is saved.",
  monitor: "This works. Saving it restarts the panels, so the screens are dark for a few seconds.",
  process:
    "This works. Saving it restarts the service: the screens are dark for a few seconds, and this page loads again.",
}
/** The Pi names the place in its message: "at line 12 column 3". */
const lineOf = (message: string) => {
  const line = /\bline (\d+)/.exec(message)?.[1]
  return line ? Number(line) : null
}
