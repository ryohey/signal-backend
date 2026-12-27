import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps"
import { z } from "zod"
import { drawNotes } from "./drawNotes"
import { getStrings, type Strings } from "./localize"
import { readSong, type SongFile } from "./readSong"
import { SongPlayer } from "./SongPlayer"

type Status = "waiting" | "ready" | "loading" | "playing" | "failed"

/** What the player needs from the answer of create_song and edit_song */
const summarySchema = z.object({
  name: z.string(),
  midi_url: z.url(),
  editor_url: z.url(),
})

const getElement = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T

const card = getElement("card")
const name = getElement("name")
const detail = getElement("detail")
const playButton = getElement<HTMLButtonElement>("play")
const openButton = getElement<HTMLButtonElement>("open")
const roll = getElement("roll")
const notes = getElement<HTMLCanvasElement>("notes")
const played = getElement<HTMLCanvasElement>("played")
const playhead = getElement("playhead")

let strings: Strings = getStrings(navigator.language)
let status: Status = "waiting"
let message: keyof Strings | null = "writing"
let song: SongFile | null = null
let player: SongPlayer | null = null
let editorUrl: string | null = null

const formatTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`

const showPosition = () => {
  const duration = song?.duration ?? 0
  const time = player?.currentTime ?? 0
  const progress = duration === 0 ? 0 : time / duration
  const text = `${formatTime(time)} / ${formatTime(duration)}`
  card.classList.toggle("started", time > 0 || status === "playing")
  played.style.clipPath = `inset(0 ${(1 - progress) * 100}% 0 0)`
  playhead.style.left = `${progress * 100}%`
  roll.ariaValueMax = String(Math.floor(duration))
  roll.ariaValueNow = String(Math.floor(time))
  roll.ariaValueText = text
  if (message === null && detail.textContent !== text) {
    detail.textContent = text
  }
}

const render = () => {
  card.dataset.status = status
  playButton.disabled = song === null
  playButton.ariaLabel = strings[status === "playing" ? "pause" : "play"]
  openButton.disabled = editorUrl === null
  openButton.textContent = strings.open
  roll.ariaLabel = strings.position
  if (message !== null) {
    detail.textContent = strings[message]
  }
  showPosition()
}

const setStatus = (next: Status, nextMessage: keyof Strings | null = null) => {
  status = next
  message = nextMessage
  render()
}

const animate = () => {
  if (status === "playing") {
    showPosition()
    requestAnimationFrame(animate)
  }
}

const play = async (from?: number) => {
  if (player === null) {
    return
  }
  setStatus("loading", "loadingSounds")
  try {
    await player.play(from)
  } catch (e) {
    console.error(e)
    setStatus("ready", "playFailed")
    return
  }
  // Paused while it was loading
  if (status === "loading") {
    setStatus("playing")
    requestAnimationFrame(animate)
  }
}

const pause = () => {
  player?.pause()
  setStatus("ready")
}

const draw = () => {
  if (song !== null) {
    drawNotes(notes, song)
    drawNotes(played, song)
  }
}

const showSong = async (result: unknown) => {
  const { success, data: summary } = summarySchema.safeParse(result)
  if (!success) {
    setStatus("failed", "failed")
    return
  }
  name.textContent = summary.name || strings.untitled
  editorUrl = summary.editor_url
  try {
    const res = await fetch(summary.midi_url)
    if (!res.ok) {
      throw new Error(`The song answered ${res.status}`)
    }
    song = readSong(await res.arrayBuffer())
  } catch (e) {
    console.error(e)
    editorUrl = null
    setStatus("failed", "loadFailed")
    return
  }
  player = new SongPlayer(song.midi, () => setStatus("ready"))
  draw()
  setStatus("ready")
}

playButton.addEventListener("click", () => {
  if (status === "playing" || status === "loading") {
    pause()
  } else {
    void play()
  }
})

openButton.addEventListener("click", () => {
  if (editorUrl !== null) {
    void app.openLink({ url: editorUrl })
  }
})

roll.addEventListener("click", (e) => {
  if (song !== null) {
    const { left, width } = roll.getBoundingClientRect()
    void play(((e.clientX - left) / width) * song.duration)
  }
})

const KEY_STEP = 5

roll.addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP }[e.key]
  if (step !== undefined && song !== null && player !== null) {
    e.preventDefault()
    const time = player.currentTime + step
    void play(Math.min(Math.max(time, 0), song.duration))
  }
})

new ResizeObserver(draw).observe(roll)

const app = new App({ name: "signal player", version: "1.0.0" })

const applyHostContext = () => {
  const { theme, styles, locale, safeAreaInsets } = app.getHostContext() ?? {}
  if (theme !== undefined) {
    applyDocumentTheme(theme)
  }
  if (styles?.variables !== undefined) {
    applyHostStyleVariables(styles.variables)
  }
  if (styles?.css?.fonts !== undefined) {
    applyHostFonts(styles.css.fonts)
  }
  if (locale !== undefined) {
    strings = getStrings(locale)
    document.documentElement.lang = locale
  }
  if (safeAreaInsets !== undefined) {
    const { top, right, bottom, left } = safeAreaInsets
    document.body.style.padding = `${top}px ${right}px ${bottom}px ${left}px`
  }
  render()
}

app.addEventListener("hostcontextchanged", applyHostContext)
app.addEventListener("toolresult", ({ isError, structuredContent }) => {
  void showSong(isError ? null : structuredContent)
})
app.addEventListener("toolcancelled", () => setStatus("failed", "failed"))
// The title is there long before the song is
app.addEventListener("toolinputpartial", ({ arguments: song }) => {
  if (typeof song?.name === "string") {
    name.textContent = song.name
  }
})

render()
await app.connect()
applyHostContext()
