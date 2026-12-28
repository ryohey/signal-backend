import { type AnyEvent, read } from "midifile-ts"
import {
  eventSchema,
  getLastTick,
  type Note,
  normalizeSong,
  type Song,
  type SongEvent,
  type Track,
} from "./song.js"

// Follows the editor (packages/core/src/midi in the signal repository), so that
// the AI sees a song like people do

const utf8 = new TextDecoder("utf-8", { fatal: true })
const shiftJis = new TextDecoder("shift_jis", { fatal: true })

const tryDecode = (decoder: typeof utf8, bytes: Uint8Array) => {
  try {
    return decoder.decode(bytes)
  } catch {
    return null
  }
}

// A MIDI file does not say how its texts are encoded, and midifile-ts reads one
// character per byte. Western text can pass as kanji, but not as kana.
const decodeText = (text: string) => {
  const bytes = Buffer.from(text, "latin1")
  const japanese = tryDecode(shiftJis, bytes)
  return (
    tryDecode(utf8, bytes) ??
    (japanese !== null && /[\u3041-\u3096\u30a1-\u30fa]/.test(japanese)
      ? japanese
      : text)
  )
}

type Ticked = AnyEvent & { tick: number }

const addTicks = (events: AnyEvent[]): Ticked[] => {
  let tick = 0
  return events.map((e) => {
    tick += e.deltaTime
    return { ...e, tick }
  })
}

const getChannel = (events: Ticked[]) =>
  events.find((e) => e.type === "channel")?.channel

/** Files of format 0 have all channels in one track */
const splitChannels = (events: Ticked[]): Ticked[][] => {
  const others: Ticked[] = []
  const channels: Ticked[][] = []
  for (const e of events) {
    if (e.type === "channel") {
      channels[e.channel] ??= []
      channels[e.channel]?.push(e)
    } else {
      others.push(e)
    }
  }
  // flat leaves out the channels without events
  return [others, ...channels.flatMap((events) => [events])]
}

/** An end belongs to the earliest start that has none, as in the editor */
const readNotes = (events: Ticked[]): Note[] => {
  const notes: Note[] = []
  // Not Array.shift, which takes long when a file has very many starts
  const started = new Map<
    number,
    { starts: { tick: number; velocity: number }[]; ended: number }
  >()
  for (const e of events) {
    if (e.type !== "channel") {
      continue
    }
    if (e.subtype === "noteOn") {
      const key = started.get(e.noteNumber) ?? { starts: [], ended: 0 }
      key.starts.push({ tick: e.tick, velocity: Math.min(e.velocity, 127) })
      started.set(e.noteNumber, key)
    } else if (e.subtype === "noteOff") {
      const key = started.get(e.noteNumber)
      const start = key?.starts[key.ended]
      if (key !== undefined && start !== undefined) {
        key.ended++
        const { tick, velocity } = start
        notes.push([tick, Math.max(1, e.tick - tick), e.noteNumber, velocity])
      }
    }
  }
  return notes
}

const toBpm = (microsecondsPerBeat: number) =>
  // Without the digits that only come from rounding to microseconds
  Math.min(
    1000,
    Math.max(4, Math.round(60_000_000_000 / microsecondsPerBeat) / 1000),
  )

const readEvents = (events: Ticked[]): SongEvent[] =>
  events.flatMap((e) => {
    const {
      tick,
      type,
      deltaTime,
      channel,
      ...fields
    }: Ticked & {
      channel?: number
    } = e
    const event =
      type === "sysEx" || type === "dividedSysEx"
        ? { ...fields, tick, subtype: type }
        : "microsecondsPerBeat" in e
          ? { tick, subtype: "setTempo", bpm: toBpm(e.microsecondsPerBeat) }
          : "text" in e
            ? { ...fields, tick, text: decodeText(e.text) }
            : { ...fields, tick }
    // Leaves out notes, and what the format does not know
    const { success, data } = eventSchema.safeParse(event)
    return success ? [data] : []
  })

const COLOR_EVENT = [...Buffer.from("Sign"), 1]

/** The event of the editor for the color of a track, see toMidi.ts */
const readColor = (e: SongEvent): string | null =>
  e.subtype === "sequencerSpecific" &&
  e.data.length === 9 &&
  COLOR_EVENT.every((byte, i) => e.data[i] === byte)
    ? `#${Buffer.from(e.data.slice(6)).reverse().toString("hex")}`
    : null

const readTrack = (events: Ticked[]): Track => {
  const channel = getChannel(events)
  const name = events.find((e) => "subtype" in e && e.subtype === "trackName")
  const all = readEvents(events)
  const color = all.map(readColor).find((color) => color !== null)
  return {
    name:
      name !== undefined && "text" in name
        ? decodeText(name.text).slice(0, 200)
        : "",
    ...(channel !== undefined && { channel }),
    ...(color !== undefined && { color }),
    notes: readNotes(events),
    events: all.filter((e) => readColor(e) === null),
  }
}

/**
 * A track without a channel can not be written back as it is, so its events go
 * to the conductor track. Its name is often a credit, and stays as a text.
 */
const mergeConductors = ([first, ...rest]: Track[]): Track => ({
  name: "",
  notes: [],
  ...(first?.color !== undefined && { color: first.color }),
  events: [
    ...(first?.events ?? []),
    ...rest.flatMap(({ name, events }) => [
      ...(name === ""
        ? []
        : [{ tick: 0, subtype: "text", text: name } satisfies SongEvent]),
      ...events,
    ]),
  ],
})

const isLoopMarker = (e: SongEvent, name: "loopstart" | "loopend") =>
  e.subtype === "marker" && e.text.trim().toLowerCase() === name

/** The markers for a loop are a convention that the editor follows too */
const extractLoop = (tracks: Track[]): Pick<Song, "loop" | "tracks"> => {
  const events = tracks
    .flatMap(({ events }) => events)
    .toSorted((a, b) => a.tick - b.tick)
  const start = events.find((e) => isLoopMarker(e, "loopstart"))
  const begin = start?.tick ?? 0
  const stop = events.find((e) => isLoopMarker(e, "loopend") && e.tick > begin)
  // The start or the end of the song counts for a missing one
  const end = stop?.tick ?? getLastTick({ tracks })
  if ((start === undefined && stop === undefined) || begin >= end) {
    return { loop: null, tracks }
  }
  return {
    loop: { begin, end },
    tracks: tracks.map((track) => ({
      ...track,
      events: track.events.filter(
        (e) => !isLoopMarker(e, "loopstart") && !isLoopMarker(e, "loopend"),
      ),
    })),
  }
}

/** The opposite of songToMidi. Throws when it is no MIDI file. */
export const songFromMidi = (name: string, midi: Uint8Array): Song => {
  const { header, tracks } = read(midi)
  const ticked = tracks.map(addTicks)
  const all = (
    header.formatType === 0 ? ticked.flatMap(splitChannels) : ticked
  ).map(readTrack)
  const conductor = mergeConductors(
    all.filter(({ channel }) => channel === undefined),
  )
  return normalizeSong({
    name: name.trim().slice(0, 200),
    timebase: header.ticksPerBeat,
    ...extractLoop([
      conductor,
      ...all.filter(({ channel }) => channel !== undefined),
    ]),
  })
}
