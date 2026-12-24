import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { ArrowLeft, Check, X } from "lucide-react"
import { Link } from "react-router"

import { useMedia } from "@/app/media"
import { Button } from "@/components/arc/button/button"
import { ChipGroup } from "@/components/arc/chip-group/chip-group"
import { SearchField } from "@/components/arc/search-field/search-field"
import { Select } from "@/components/arc/select/select"
import { step } from "@/components/Library/shelf"
import { ApiError, errorMessage } from "@/data/api"
import { placeOf } from "@/data/catalog"
import { change, configNow, useConfig, useSecret } from "@/data/changes"
import { classifyLink, gifNameError, suggestName } from "@/data/gif"
import { formatMb, gifBudget, gifMb, rememberFrames } from "@/data/gif-memory"
import { useGifMemory, useGifSearch, useGifTerms } from "@/data/queries"
import type { GifCfg, GifHit } from "@/data/types"
import { count } from "@/data/words"
import { GifPicture, NameField } from "./GifForm"
import { added, linkIn, linkProblem, savedAs, tidyName, titleIn, wordsIn } from "./gifs"
import shell from "@/components/Library/Library.module.css"
import styles from "./AddGif.module.css"
import form from "./GifForm.module.css"

const PAUSE_MS = 350
const KEY = placeOf("gif_search.giphy_key")
const KEY_PLACE = `${KEY?.page}#${KEY?.anchor}`

/** A GIF that was picked, before it is saved. */
interface Picked {
  url: string
  title: string
  picture?: string
  frames: number | null
}

/** Finds a GIF on GIPHY or takes a link, then asks for its name. A sheet on phones. */
export function AddGif({ open, onClose }: { open: boolean; onClose: () => void }) {
  const opener = useRef<Element | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const touch = useMedia("(pointer: coarse)")
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={shell.scrim} />
        <Dialog.Content
          ref={box}
          className={shell.dialog}
          aria-describedby={undefined}
          // the first Escape in a filled field empties it
          onEscapeKeyDown={(e) => {
            if (search.current?.value && document.activeElement === search.current) e.preventDefault()
          }}
          onOpenAutoFocus={(e) => {
            opener.current = document.activeElement
            e.preventDefault()
            // a keyboard over the pictures is not what a tap asked for
            if (touch) box.current?.focus()
            else search.current?.focus()
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            const back = opener.current?.isConnected ? opener.current : document.querySelector("[data-add]")
            if (back instanceof HTMLElement) back.focus()
          }}
        >
          <Steps search={search} onClose={onClose} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Steps({ search, onClose }: { search: RefObject<HTMLInputElement | null>; onClose: () => void }) {
  const [text, setText] = useState("")
  const [picked, setPicked] = useState<Picked | null>(null)
  const hasKey = useSecret("gif_search.giphy_key")
  const back = useRef(false)
  useEffect(() => {
    if (picked !== null || !back.current) return
    back.current = false
    search.current?.focus()
  }, [picked, search])
  return (
    <>
      <header className={shell.head}>
        <div>
          <Dialog.Title className={shell.title}>{picked ? "Save the GIF" : "Add a GIF"}</Dialog.Title>
          <p className={shell.description}>
            {picked
              ? "It becomes a widget with this name."
              : hasKey
                ? "Search GIPHY, or paste a link."
                : "From a page on GIPHY or Tenor, or an address that ends in .gif."}
          </p>
        </div>
        <Dialog.Close asChild>
          <Button variant="ghost" size="sm" iconOnly aria-label="Close">
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </Dialog.Close>
      </header>
      {picked ? (
        <Save
          picked={picked}
          onBack={() => {
            back.current = true
            setPicked(null)
          }}
          onSaved={onClose}
        />
      ) : (
        <Find text={text} onText={setText} search={search} onPick={setPicked} />
      )}
    </>
  )
}

/** Follows the typing with a pause, so not every letter is searched for. Empty text needs none. */
function usePaused(text: string): [string, (text: string) => void] {
  const [paused, setPaused] = useState(text)
  useEffect(() => {
    const timer = setTimeout(() => setPaused(text), text ? PAUSE_MS : 0)
    return () => clearTimeout(timer)
  }, [text])
  return [paused, setPaused]
}

interface FindProps {
  text: string
  onText: (text: string) => void
  search: RefObject<HTMLInputElement | null>
  onPick: (picked: Picked) => void
}
function Find({ text, onText, search, onPick }: FindProps) {
  const config = useConfig()
  const gifs = config.gifs ?? []
  const hasKey = useSecret("gif_search.giphy_key")
  const link = linkIn(text)
  const typed = link === null ? wordsIn(text) : ""
  const [words, searchNow] = usePaused(typed)
  const results = useGifSearch(words, config.gif_search.rating, hasKey && link === null)
  const terms = useGifTerms(hasKey)
  const body = useRef<HTMLDivElement>(null)
  const [stop, setStop] = useState(0)
  const [of, setOf] = useState(words)
  if (of !== words) {
    setOf(words)
    setStop(0)
  }
  useEffect(() => {
    body.current?.scrollTo({ top: 0 })
  }, [words])

  // GIPHY can have the same one on two pages
  const hits = useMemo(
    () => [...new Map((results.data?.pages ?? []).flatMap((p) => p.results).map((h) => [h.id, h])).values()],
    [results.data]
  )
  const waiting = hasKey && link === null && (results.isPending || typed !== words)
  const takeLink = () => {
    if (link !== null && linkProblem(link, gifs) === null)
      onPick({ url: link, title: titleIn(link), frames: null })
  }

  const tiles = () => [...(body.current?.querySelectorAll<HTMLElement>("[data-tile]") ?? [])]
  const focus = (i: number) => {
    setStop(i)
    tiles()[i]?.focus()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const list = tiles()
    const at = list.indexOf(document.activeElement as HTMLElement)
    if (at < 0 || e.ctrlKey || e.metaKey || e.altKey) return
    const rows: number[] = []
    list.forEach((tile, i) => {
      if (i > 0 && tile.offsetTop === list[i - 1].offsetTop) rows[rows.length - 1]++
      else rows.push(1)
    })
    const to = step(e.key, at, rows)
    if (to !== null) {
      e.preventDefault()
      focus(to)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      search.current?.focus()
    }
  }

  const chips = (terms.data?.terms ?? []).slice(0, 10)
  return (
    <>
      <div className={shell.tools}>
        <SearchField
          ref={search}
          label={hasKey ? "Search GIPHY or paste a link" : "Paste a link to a GIF"}
          placeholder={hasKey ? "Search GIPHY or paste a link" : "Paste a link to a GIF"}
          autoComplete="off"
          autoCapitalize="none"
          value={text}
          onValueChange={onText}
          onKeyDown={(e) => {
            if (e.key === "Escape" && text) {
              e.preventDefault()
              onText("")
            } else if (e.key === "ArrowDown" && tiles().length) {
              e.preventDefault()
              focus(0)
            } else if (e.key === "Enter") {
              e.preventDefault()
              if (link === null) searchNow(typed)
              else takeLink()
            }
          }}
        />
        {hasKey && link === null && chips.length > 0 && (
          <div className={shell.chips}>
            <ChipGroup
              label="Popular searches"
              options={chips.map((t) => ({ value: t, label: t }))}
              multiple={false}
              value={chips.includes(typed) ? [typed] : []}
              onValueChange={([term]) => {
                onText(term ?? "")
                searchNow(term ?? "")
              }}
            />
          </div>
        )}
      </div>
      <div ref={body} className={shell.body} onKeyDown={onKeyDown}>
        {link !== null ? (
          <FromLink link={link} gifs={gifs} onTake={takeLink} />
        ) : !hasKey ? (
          <None title="Search needs a GIPHY key" text="It is free. A link to a GIF works without one.">
            <Link className={styles.go} to={KEY_PLACE}>
              Add a key in Sources
            </Link>
          </None>
        ) : waiting ? (
          <>
            <p className="sr-only" role="status">
              {typed ? "Searching" : "Loading"}
            </p>
            <ul className={shell.grid} aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => (
                <li key={i} className={shell.ghost} />
              ))}
            </ul>
          </>
        ) : results.isError && hits.length === 0 ? (
          <Failed error={results.error} onRetry={() => void results.refetch()} />
        ) : hits.length === 0 ? (
          <None
            title={words ? `GIPHY has nothing for “${words}”` : "GIPHY has nothing now"}
            text="Try another word, or paste a link."
          />
        ) : (
          <>
            <p className="sr-only" role="status">
              {words ? `${count(hits.length, "GIF")} for ${words}` : `${count(hits.length, "popular GIF")}`}
            </p>
            <ul className={shell.grid}>
              {hits.map((hit, i) => (
                <Hit
                  key={hit.id}
                  hit={hit}
                  saved={savedAs(gifs, hit.url)?.name ?? null}
                  tabStop={i === Math.min(stop, hits.length - 1)}
                  onFocus={() => setStop(i)}
                  onPick={() =>
                    onPick({
                      url: hit.url,
                      title: hit.title || words,
                      picture: hit.preview,
                      frames: hit.frames,
                    })
                  }
                />
              ))}
            </ul>
            {results.isFetchNextPageError && (
              <p className={styles.bad} role="alert">
                {sentence(results.error)}
              </p>
            )}
            {results.hasNextPage && (
              <div className={styles.more}>
                <Button
                  variant="secondary"
                  loading={results.isFetchingNextPage}
                  onClick={() => void results.fetchNextPage()}
                >
                  Show more
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {hasKey && (
        <footer className={shell.foot}>
          <p className={styles.giphy}>Powered by GIPHY</p>
        </footer>
      )}
    </>
  )
}

const sentence = (e: unknown) => errorMessage(e).replace(/([^.])$/, "$1.")

function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const key = error instanceof ApiError && /key/i.test(error.message)
  return (
    <None title="The search did not work" text={sentence(error)}>
      {key ? (
        <Link className={styles.go} to={KEY_PLACE}>
          Check the key in Sources
        </Link>
      ) : (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </None>
  )
}

function None({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className={shell.none}>
      <p role="status">{title}</p>
      <p>{text}</p>
      {children}
    </div>
  )
}

function FromLink({ link, gifs, onTake }: { link: string; gifs: GifCfg[]; onTake: () => void }) {
  const problem = linkProblem(link, gifs)
  // with a link that does not work there is no picture either
  const known = classifyLink(link).ok
  return (
    <div className={styles.link}>
      {known && <GifPicture url={link} />}
      {problem ? (
        <p className={styles.bad} role="status">
          {problem}
        </p>
      ) : (
        <Button onClick={onTake}>Use this GIF</Button>
      )}
    </div>
  )
}

interface HitProps {
  hit: GifHit
  /** The name it is saved under already. */
  saved: string | null
  tabStop: boolean
  onFocus: () => void
  onPick: () => void
}
function Hit({ hit, saved, tabStop, onFocus, onPick }: HitProps) {
  const title = hit.title.replace(/\s+GIF(\s+by\s+.*)?$/i, "") || "Untitled"
  return (
    <li>
      <button
        type="button"
        data-tile=""
        className={shell.tile}
        aria-disabled={saved !== null || undefined}
        tabIndex={tabStop ? 0 : -1}
        onFocus={onFocus}
        onClick={() => saved === null && onPick()}
      >
        <Loop src={hit.preview} />
        <span className={`${shell.name} ${styles.title}`}>{title}</span>
        {saved !== null && (
          <span className={shell.from}>
            <Check size={12} strokeWidth={2} aria-hidden="true" /> Saved as {saved}
          </span>
        )}
      </button>
    </li>
  )
}

/** A GIF that moves; only its first frame for people who do not want that. */
function Loop({ src }: { src: string }) {
  const still = useMedia("(prefers-reduced-motion: reduce)")
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!still) return
    let there = true
    const img = new Image()
    img.referrerPolicy = "no-referrer"
    img.onload = () => {
      const ctx = there ? canvas.current?.getContext("2d") : null
      if (!ctx) return
      const side = Math.min(img.naturalWidth, img.naturalHeight)
      const [x, y] = [(img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2]
      ctx.drawImage(img, x, y, side, side, 0, 0, 208, 208)
    }
    img.src = src
    return () => {
      there = false
    }
  }, [still, src])
  return still ? (
    <canvas ref={canvas} className={styles.still} width={208} height={208} />
  ) : (
    <img
      src={src}
      alt=""
      width={104}
      height={104}
      loading="lazy"
      referrerPolicy="no-referrer"
      draggable={false}
    />
  )
}

const NOWHERE = "none"

function Save({ picked, onBack, onSaved }: { picked: Picked; onBack: () => void; onSaved: () => void }) {
  const config = useConfig()
  const { data: memory } = useGifMemory()
  const names = (config.gifs ?? []).map((g) => g.name)
  const [name, setName] = useState(() => suggestName(picked.title, names))
  const [error, setError] = useState<string | null>(null)
  const [screen, setScreen] = useState(NOWHERE)

  const mb = gifMb(picked.frames, memory?.frame_bytes, memory?.max_frames)
  const left = memory ? gifBudget(memory, config).leftMb : null
  const tight = screen !== NOWHERE && left !== null && mb > left
  const submit = () => {
    const { config } = configNow()
    const gifs = config.gifs ?? []
    const gif = { name: tidyName(name), url: picked.url }
    const wrong = gifNameError(gif.name, gifs, null) ?? linkProblem(gif.url, gifs)
    setError(wrong)
    if (wrong) return
    const on = screen === NOWHERE ? null : Number(screen)
    rememberFrames(gif.url, picked.frames)
    void change({
      text: on === null ? `${gif.name} saved` : `${gif.name} saved, and added to Screen ${on + 1}`,
      set: added(config, gif, on),
    })
    onSaved()
  }
  return (
    <form
      className={`${shell.body} ${styles.save}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <GifPicture url={picked.url} src={picked.picture} />
      <div className={form.form}>
        <NameField
          value={name}
          error={error}
          autoFocus
          onChange={(text) => {
            setName(text)
            setError(null)
          }}
        />
        <Select
          label="Put it on"
          value={screen}
          onValueChange={setScreen}
          options={[
            { value: NOWHERE, label: "No screen yet" },
            ...config.screens.map((_, i) => ({ value: String(i), label: `Screen ${i + 1}` })),
          ]}
        />
        <p className={styles.size} data-tight={tight || undefined} role="status">
          {tight
            ? `It can take ${formatMb(mb)} of memory, and ${formatMb(left)} is left for GIFs. Take another one off a screen, or pick a shorter one.`
            : `It takes ${formatMb(mb)} of memory at most, only while it is on a screen.`}
        </p>
        <div className={form.buttons}>
          <Button type="submit">Save</Button>
          <Button type="button" variant="ghost" onClick={onBack}>
            <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
            Back
          </Button>
        </div>
      </div>
    </form>
  )
}
