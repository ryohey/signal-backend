import { z } from "zod"

// The JSON that the AI and the server exchange. It has everything that a MIDI
// file can hold, with the names that the editor uses for its events
// (TrackEvent.ts in the signal repository). What differs from there is shorter:
//
// - A note is an array, because songs have thousands of them.
// - Events have no id, and no type, because subtype alone tells them apart.
// - A tempo is in BPM.
// - The name and the color of a track are fields and not events.

/** The largest number that a delta time of a MIDI file can hold */
export const MAX_TICK = 0x0fffffff
export const MAX_TRACKS = 256
/** Notes and events of a song. More do not fit into a document. */
export const MAX_ITEMS = 200_000

const int = (min: number, max: number) => z.number().int().min(min).max(max)
const tick = int(0, MAX_TICK)
const uint7 = int(0, 127)
const bytes = z.array(int(0, 255)).max(65536)
const text = z.string().max(10000)

const event = <T extends string, F extends z.ZodRawShape>(
  subtype: T,
  fields: F,
) => z.strictObject({ tick, subtype: z.literal(subtype), ...fields })

export const eventSchema = z.discriminatedUnion("subtype", [
  event("controller", { controllerType: uint7, value: uint7 }),
  event("programChange", { value: uint7 }),
  event("pitchBend", { value: int(0, 16383) }),
  event("channelAftertouch", { amount: uint7 }),
  event("noteAftertouch", { noteNumber: uint7, amount: uint7 }),
  // The slowest one is the longest beat that a MIDI file can hold
  event("setTempo", { bpm: z.number().min(4).max(1000) }),
  event("timeSignature", {
    numerator: int(1, 255),
    denominator: z.literal([1, 2, 4, 8, 16, 32, 64, 128]),
    metronome: int(0, 255).default(24),
    thirtyseconds: int(0, 255).default(8),
  }),
  event("keySignature", { key: int(-7, 7), scale: int(0, 1) }),
  event("lyrics", { text }),
  event("marker", { text }),
  event("cuePoint", { text }),
  event("text", { text }),
  event("copyrightNotice", { text }),
  event("instrumentName", { text }),
  event("sysEx", { data: bytes }),
  event("dividedSysEx", { data: bytes }),
  event("sequencerSpecific", { data: bytes }),
  event("sequenceNumber", { number: int(0, 65535) }),
  event("midiChannelPrefix", { value: int(0, 15) }),
  event("portPrefix", { port: uint7 }),
  event("smpteOffset", {
    frameRate: z.literal([24, 25, 29, 30]),
    hour: int(0, 23),
    min: int(0, 59),
    sec: int(0, 59),
    frame: int(0, 29),
    subframe: int(0, 99),
  }),
])

export type SongEvent = z.output<typeof eventSchema>

// Every conversation pays for the description of the tools, so the AI sees
// short types with the rules in words, and the full check comes after that

const looseEventSchema = z
  .looseObject({
    tick,
    subtype: z.enum(eventSchema.options.map((o) => o.shape.subtype.value)),
  })
  .pipe(eventSchema)

export const eventsSchema = z.array(looseEventSchema)

const EVENTS_DESCRIPTION = `Everything that is not a note. Fields per subtype, besides tick:
controller {controllerType, value} (0-127 each: 1 modulation, 7 volume, 10 pan, 11 expression, 64 sustain, 91 reverb, 93 chorus; all others work too, also bank select 0/32 and RPN 101/100/6/38)
programChange {value} (General MIDI instrument from 0, on channel 9 the drum kit)
pitchBend {value} (0-16383, center 8192)
channelAftertouch {amount}, noteAftertouch {noteNumber, amount}
setTempo {bpm}, timeSignature {numerator, denominator}, keySignature {key: sharps, negative for flats, scale: 0 major, 1 minor}: only in the conductor track
lyrics, marker, cuePoint, text, copyrightNotice, instrumentName {text}
sysEx, dividedSysEx, sequencerSpecific {data: bytes, without F0 at the start}
sequenceNumber {number}, midiChannelPrefix {value}, portPrefix {port}, smpteOffset {frameRate, hour, min, sec, frame, subframe}`

/** Start and length in ticks, note number, velocity */
export type Note = [
  tick: number,
  duration: number,
  noteNumber: number,
  velocity: number,
]

const NOTE_RANGES = [
  ["tick", 0, MAX_TICK],
  ["duration", 1, MAX_TICK],
  ["noteNumber", 0, 127],
  ["velocity", 1, 127],
] as const

const noteSchema = z
  .array(z.number().int())
  .length(4)
  .transform((note, ctx) => {
    for (const [i, [name, min, max]] of NOTE_RANGES.entries()) {
      const value = note[i]
      if (value === undefined || value < min || value > max) {
        ctx.addIssue({
          code: "custom",
          message: `${name} has to be from ${min} to ${max}, but is ${value}`,
        })
        return z.NEVER
      }
    }
    return note as Note
  })

export const notesSchema = z
  .array(noteSchema)
  .describe(
    "Each note is [tick, duration, noteNumber, velocity]: start and length in ticks, 60 is middle C, velocity 1-127",
  )

export const channelSchema = int(0, 15).describe(
  "MIDI channel from 0. 9 is for drums. Give every instrument its own.",
)
export const trackNameSchema = z.string().max(200)
export const colorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .describe("Color of the track in the editor, as #rrggbb")

export const trackSchema = z.strictObject({
  name: trackNameSchema.default(""),
  channel: channelSchema.optional(),
  color: colorSchema.optional(),
  notes: notesSchema.default([]),
  events: eventsSchema.default([]),
})

export type Track = z.output<typeof trackSchema>

export const songNameSchema = z.string().trim().max(200)

export const loopSchema = z
  .strictObject({ begin: tick, end: tick })
  .refine(({ begin, end }) => begin < end, "begin has to be before end")
  .describe("The part that repeats when looping is turned on, in ticks")

export const songSchema = z.strictObject({
  name: songNameSchema.describe("Title of the song"),
  timebase: int(24, 15360).default(480).describe("Ticks per quarter note"),
  loop: loopSchema.nullable().default(null),
  tracks: z
    .array(
      trackSchema.extend({
        events: eventsSchema.default([]).describe(EVENTS_DESCRIPTION),
      }),
    )
    .min(1)
    .max(MAX_TRACKS)
    .describe(
      "The first track is the conductor track: no channel and no notes, only setTempo, timeSignature and the like. All others have a channel, and start with a programChange at tick 0.",
    ),
})

export type Song = z.output<typeof songSchema>

const byTick = (a: SongEvent, b: SongEvent) => a.tick - b.tick

const sortTrack = (track: Track): Track => ({
  ...track,
  notes: track.notes.toSorted((a, b) => a[0] - b[0] || a[2] - b[2]),
  events: track.events.toSorted(byTick),
})

const isConductorEvent = ({ subtype }: SongEvent) =>
  subtype === "setTempo" || subtype === "timeSignature"

/**
 * Sorts by tick, and puts the song into the shape that the editor gives to
 * every file: one conductor track at the start, which has all tempos and time
 * signatures.
 */
export const normalizeSong = (song: Song): Song => {
  const [first, ...rest] = song.tracks
  const hasConductor =
    first !== undefined &&
    first.channel === undefined &&
    first.notes.length === 0
  const conductor: Track = hasConductor
    ? first
    : { name: "", notes: [], events: [] }
  const others = hasConductor ? rest : song.tracks

  return {
    ...song,
    tracks: [
      {
        ...conductor,
        // The title of the song goes there
        name: "",
        events: [
          ...conductor.events,
          ...others.flatMap(({ events }) => events.filter(isConductorEvent)),
        ],
      },
      ...others.map((track) => ({
        ...track,
        channel: track.channel ?? 0,
        events: track.events.filter((e) => !isConductorEvent(e)),
      })),
    ].map(sortTrack),
  }
}

export const countItems = ({ tracks }: Song) =>
  tracks.reduce(
    (count, { notes, events }) => count + notes.length + events.length,
    0,
  )

const MIN_EVENT_BYTES = 3

/**
 * What an event needs in a MIDI file, or a little less. A few events with long
 * texts can need more than thousands of notes.
 */
const estimateEventBytes = (e: SongEvent) =>
  MIN_EVENT_BYTES +
  ("text" in e ? e.text.length : 0) +
  ("data" in e && Array.isArray(e.data) ? e.data.length : 0)

/** The start and the end */
const NOTE_BYTES = 8

export const estimateBytes = ({
  notes,
  events,
}: Pick<Track, "notes" | "events">) =>
  events.reduce(
    (bytes, e) => bytes + estimateEventBytes(e),
    notes.length * NOTE_BYTES,
  )

/** Where the last note ends, or the last event is */
export const getLastTick = ({ tracks }: Pick<Song, "tracks">) =>
  tracks.reduce((last, { notes, events }) => {
    // Not Math.max(...ticks), which fails with too many of them
    const end = notes.reduce((t, [tick, d]) => Math.max(t, tick + d), last)
    return Math.max(end, events.at(-1)?.tick ?? 0)
  }, 0)

/** Seconds from the start to a tick, with all changes of the tempo */
export const toSeconds = ({ tracks, timebase }: Song, tick: number) => {
  let seconds = 0
  let last = 0
  let bpm = 120
  const advance = (to: number) => {
    seconds += ((to - last) / timebase) * (60 / bpm)
    last = to
  }
  for (const e of tracks[0]?.events ?? []) {
    if (e.subtype === "setTempo" && e.tick < tick) {
      advance(e.tick)
      bpm = e.bpm
    }
  }
  advance(tick)
  return seconds
}
