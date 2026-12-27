import type { SongFile } from "./readSong"

// The same as on the community pages. One per part, in the order of the
// channels. Readable on both themes.
const PART_COLORS = [
  "hsl(230 80% 66%)",
  "hsl(172 60% 42%)",
  "hsl(40 85% 52%)",
  "hsl(346 72% 62%)",
  "hsl(270 65% 67%)",
  "hsl(200 75% 52%)",
  "hsl(18 82% 60%)",
  "hsl(120 38% 50%)",
]

/** Narrow songs still look like melodies and not like stripes */
const MIN_PITCHES = 24
const PADDING = 8

/** Draws the whole song into the canvas, at the size that it has on the page */
export const drawNotes = (
  canvas: HTMLCanvasElement,
  { parts, duration }: SongFile,
) => {
  const { clientWidth: width, clientHeight } = canvas
  const ratio = window.devicePixelRatio
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(clientHeight * ratio)
  const context = canvas.getContext("2d")
  if (context === null || duration === 0) {
    return
  }
  context.scale(ratio, ratio)

  let low = 127
  let high = 0
  for (const { pitch } of parts.flat()) {
    low = Math.min(low, pitch)
    high = Math.max(high, pitch)
  }
  const pitches = Math.max(MIN_PITCHES, high - low + 1)
  const top = (low + high) / 2 + pitches / 2
  const row = (clientHeight - PADDING * 2) / pitches
  const noteHeight = Math.max(row, 1.5)

  for (const [i, notes] of parts.entries()) {
    context.fillStyle = PART_COLORS[i % PART_COLORS.length] ?? ""
    context.beginPath()
    for (const { pitch, start, length } of notes) {
      const noteWidth = (length / duration) * width
      context.roundRect(
        (start / duration) * width,
        PADDING + (top - pitch - 0.5) * row,
        // A gap keeps repeated notes apart
        Math.max(noteWidth - Math.min(1, noteWidth / 4), 1.5),
        noteHeight,
        Math.min(noteHeight / 2, 2),
      )
    }
    context.fill()
  }
}
