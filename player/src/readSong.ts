import { BasicMIDI } from "spessasynth_core"

interface Note {
  /** MIDI note number */
  pitch: number
  /** Seconds */
  start: number
  length: number
}

export interface SongFile {
  midi: BasicMIDI
  /** Seconds */
  duration: number
  /** One list for each channel that has notes */
  parts: Note[][]
}

const DRUM_CHANNEL = 9

/** Leaves the drums out of the parts, because their pitches mean nothing */
export const readSong = (file: ArrayBuffer): SongFile => {
  const midi = BasicMIDI.fromArrayBuffer(file)
  const channels = midi.getNoteTimes()
  const melodic = channels.filter(
    (notes, channel) => notes.length > 0 && channel % 16 !== DRUM_CHANNEL,
  )
  const parts =
    melodic.length > 0 ? melodic : channels.filter((notes) => notes.length > 0)

  return {
    midi,
    duration: midi.duration,
    parts: parts.map((notes) =>
      notes.map(({ midiNote, start, length }) => ({
        pitch: midiNote,
        start,
        length,
      })),
    ),
  }
}
