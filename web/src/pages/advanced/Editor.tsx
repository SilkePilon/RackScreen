// CodeMirror, in a chunk of its own that only this part of Advanced loads.

import { useEffect, useRef } from "react"
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { yaml } from "@codemirror/lang-yaml"
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language"
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state"
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type DecorationSet,
} from "@codemirror/view"
import { tags as t } from "@lezer/highlight"

import styles from "./Configuration.module.css"

const colors = HighlightStyle.define([
  { tag: t.comment, color: "var(--text-muted)", fontStyle: "italic" },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: "var(--foreground)", fontWeight: "500" },
  { tag: [t.string, t.special(t.string), t.content], color: "var(--code-text)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--code-number)" },
  { tag: [t.punctuation, t.separator, t.bracket], color: "var(--text-muted)" },
])

/** The line that the Pi has something against. */
const setWrong = StateEffect.define<number | null>()
const wrong = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const e of tr.effects)
      if (e.is(setWrong))
        return e.value === null || e.value > tr.state.doc.lines
          ? Decoration.none
          : Decoration.set(Decoration.line({ class: "cm-wrong" }).range(tr.state.doc.line(e.value).from))
    return tr.docChanged ? Decoration.none : marks
  },
  provide: (f) => EditorView.decorations.from(f),
})

export default function Editor(props: {
  /** What it begins with; another file is another editor. */
  text: string
  readOnly: boolean
  line: number | null
  onChange: (text: string) => void
}) {
  const { text, readOnly, line, onChange } = props
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const first = useRef(text)
  const changed = useRef(onChange)
  const locked = useRef(new Compartment())
  useEffect(() => {
    changed.current = onChange
  })
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: first.current,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          yaml(),
          syntaxHighlighting(colors),
          wrong,
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "Config file", "aria-describedby": "editor-keys" }),
          locked.current.of([]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) changed.current(u.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = editor
    return () => {
      editor.destroy()
      view.current = null
    }
  }, [])
  useEffect(() => {
    view.current?.dispatch({
      effects: locked.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    })
  }, [readOnly])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    const effects: StateEffect<unknown>[] = [setWrong.of(line)]
    if (line !== null && line <= editor.state.doc.lines)
      effects.push(EditorView.scrollIntoView(editor.state.doc.line(line).from, { y: "center" }))
    editor.dispatch({ effects })
  }, [line])
  return (
    <>
      <div ref={host} className={styles.editor} data-readonly={readOnly || undefined} />
      <p id="editor-keys" className="sr-only">
        Tab indents here. Press Escape and then Tab to leave the text.
      </p>
    </>
  )
}
