import { z } from "zod"
import { MAX_MIDI_BYTES } from "../midi/midi.js"
import {
  channelSchema,
  colorSchema,
  countItems,
  estimateBytes,
  eventsSchema,
  getLastTick,
  loopSchema,
  MAX_ITEMS,
  MAX_TICK,
  MAX_TRACKS,
  type Note,
  normalizeSong,
  notesSchema,
  type Song,
  type SongEvent,
  songNameSchema,
  type Track,
  trackNameSchema,
  trackSchema,
} from "./song.js"

const tick = z.number().int().min(0)
const trackIndex = z
  .number()
  .int()
  .min(0)
  .describe("Index in tracks. 0 is the conductor track.")
const range = {
  from: tick.describe("First tick of the range"),
  to: tick.describe("The first tick after the range"),
}

/** Tells controllers apart, which are different lanes in an editor */
const kindOf = (e: SongEvent) =>
  e.subtype === "controller" ? `controller:${e.controllerType}` : e.subtype

const editSchema = z.discriminatedUnion("op", [
  z
    .strictObject({
      op: z.literal("replace"),
      track: trackIndex,
      ...range,
      notes: notesSchema
        .optional()
        .describe(
          "Takes the place of all notes that start in the range. [] deletes them. Left out, they stay.",
        ),
      events: eventsSchema
        .optional()
        .describe(
          "In the format of create_song. Takes the place of the events of the same kinds in the range. Every controllerType is a kind of its own. Other kinds stay.",
        ),
      removeEvents: z
        .array(z.string())
        .optional()
        .describe(
          'Kinds of events to delete in the range, like "pitchBend" or "controller:11"',
        ),
    })
    .describe("Rewrites a part of a track. This does everything."),
  z
    .strictObject({
      op: z.literal("transform"),
      tracks: z.array(trackIndex).min(1),
      from: range.from.default(0),
      to: range.to.optional(),
      transpose: z.number().int().min(-127).max(127).default(0),
      velocity: z
        .number()
        .min(0)
        .max(10)
        .default(1)
        .describe("Factor, 1.2 is 20% louder"),
      shift: z.number().int().default(0).describe("Ticks to move the notes by"),
      quantize: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Grid in ticks that the starts of the notes snap to"),
    })
    .describe("Changes the notes that start in a range, without sending them"),
  z
    .strictObject({
      op: z.literal("copy"),
      track: trackIndex,
      ...range,
      at: tick.describe("Where the copy starts"),
      toTrack: trackIndex.optional().describe("Left out, the same track"),
      times: z.number().int().min(1).max(256).default(1),
    })
    .describe("Copies a range with its events over what is at the destination"),
  z
    .strictObject({
      op: z.literal("insertTime"),
      at: tick,
      length: z.number().int().min(1),
    })
    .describe("Moves everything from a tick on to the right, in all tracks"),
  z
    .strictObject({ op: z.literal("deleteTime"), ...range })
    .describe("Cuts a range out of all tracks and closes the gap"),
  z.strictObject({
    op: z.literal("addTrack"),
    track: trackSchema.describe("In the format of create_song"),
    at: trackIndex.optional().describe("Left out, at the end"),
  }),
  z.strictObject({
    op: z.literal("updateTrack"),
    track: trackIndex,
    name: trackNameSchema.optional(),
    channel: channelSchema.optional(),
    color: colorSchema.optional(),
  }),
  z.strictObject({
    op: z.literal("moveTrack"),
    track: trackIndex,
    at: trackIndex,
  }),
  z.strictObject({ op: z.literal("removeTrack"), track: trackIndex }),
  z
    .strictObject({
      op: z.literal("updateSong"),
      name: songNameSchema.optional(),
      loop: loopSchema.nullable().optional(),
    })
    .describe("null as loop removes the loop"),
])

export const editsSchema = z.array(editSchema).min(1).max(200)

type Edit = z.output<typeof editSchema>
type EditOf<T extends Edit["op"]> = Extract<Edit, { op: T }>

/** Its message is for the AI, which can then send a better edit */
export class EditError extends Error {}

const getTrack = ({ tracks }: Song, index: number): Track => {
  const track = tracks[index]
  if (track === undefined) {
    throw new EditError(
      `There is no track ${index}, only 0 to ${tracks.length - 1}`,
    )
  }
  return track
}

/** Like getTrack, for what the conductor track can not do */
const getInstrumentTrack = (song: Song, index: number): Track => {
  if (index === 0) {
    throw new EditError("Track 0 is the conductor track and has to stay as is")
  }
  return getTrack(song, index)
}

const updateTrack = (
  song: Song,
  index: number,
  update: (track: Track) => Track,
): Song => {
  const updated = update(getTrack(song, index))
  return { ...song, tracks: song.tracks.with(index, updated) }
}

const checkRange = ({ from, to }: { from: number; to: number }) => {
  if (from >= to) {
    throw new EditError(`from (${from}) has to be before to (${to})`)
  }
}

const checkInRange = (
  ticks: number[],
  { from, to }: { from: number; to: number },
) => {
  const outside = ticks.find((t) => t < from || t >= to)
  if (outside !== undefined) {
    throw new EditError(
      `Tick ${outside} is outside of the range from ${from} to ${to}. Ticks count from the start of the song.`,
    )
  }
}

const replace = (song: Song, edit: EditOf<"replace">): Song => {
  checkRange(edit)
  const { track, from, to, notes, events = [], removeEvents = [] } = edit
  checkInRange(notes?.map(([tick]) => tick) ?? [], edit)
  checkInRange(
    events.map(({ tick }) => tick),
    edit,
  )
  if (track === 0 && notes !== undefined && notes.length > 0) {
    throw new EditError("Track 0 is the conductor track and can not have notes")
  }
  const isInside = (tick: number) => tick >= from && tick < to
  const kinds = new Set([...events.map(kindOf), ...removeEvents])
  return updateTrack(song, track, (old) => ({
    ...old,
    notes:
      notes === undefined
        ? old.notes
        : [...old.notes.filter(([tick]) => !isInside(tick)), ...notes],
    events: [
      ...old.events.filter((e) => !(isInside(e.tick) && kinds.has(kindOf(e)))),
      ...events,
    ],
  }))
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max)

const transform = (
  song: Song,
  {
    tracks,
    from,
    to = Number.POSITIVE_INFINITY,
    transpose,
    velocity,
    shift,
    quantize,
  }: EditOf<"transform">,
): Song => {
  checkRange({ from, to })
  const change = ([tick, duration, noteNumber, v]: Note): Note => {
    const pitch = noteNumber + transpose
    if (pitch < 0 || pitch > 127) {
      throw new EditError(
        `transpose moves the note ${noteNumber} at tick ${tick} out of 0 to 127`,
      )
    }
    const start =
      quantize === undefined ? tick : Math.round(tick / quantize) * quantize
    return [
      Math.max(start + shift, 0),
      duration,
      pitch,
      clamp(Math.round(v * velocity), 1, 127),
    ]
  }
  return [...new Set(tracks)].reduce(
    (song, index) =>
      updateTrack(song, index, (track) => ({
        ...track,
        notes: track.notes.map((note) =>
          note[0] >= from && note[0] < to ? change(note) : note,
        ),
      })),
    song,
  )
}

const copy = (song: Song, edit: EditOf<"copy">): Song => {
  checkRange(edit)
  const { track, from, to, at, toTrack = track, times } = edit
  if ((track === 0) !== (toTrack === 0)) {
    throw new EditError("The conductor track can only be copied to itself")
  }
  const source = getTrack(song, track)
  const isInside = (tick: number) => tick >= from && tick < to
  const notes = source.notes.filter(([tick]) => isInside(tick))
  const events = source.events.filter(({ tick }) => isInside(tick))
  if (
    (notes.length + events.length) * times > MAX_ITEMS ||
    estimateBytes({ notes, events }) * times > MAX_MIDI_BYTES
  ) {
    throw new EditError("The copies would be too large")
  }
  const length = to - from
  const offsets = Array.from({ length: times }, (_, i) => at + i * length)
  const isCovered = (tick: number) => tick >= at && tick < at + times * length

  return updateTrack(song, toTrack, (old) => ({
    ...old,
    notes: [
      ...old.notes.filter(([tick]) => !isCovered(tick)),
      ...offsets.flatMap((offset) =>
        notes.map(([tick, ...rest]): Note => [tick - from + offset, ...rest]),
      ),
    ],
    events: [
      ...old.events.filter(({ tick }) => !isCovered(tick)),
      ...offsets.flatMap((offset) =>
        events.map((e) => ({ ...e, tick: e.tick - from + offset })),
      ),
    ],
  }))
}

// What stays in effect until something else is set, like an instrument or a tempo
const LASTING = new Set<SongEvent["subtype"]>([
  "controller",
  "programChange",
  "pitchBend",
  "channelAftertouch",
  "setTempo",
  "timeSignature",
  "keySignature",
])

const moveTicks = (
  song: Song,
  move: (tick: number) => number,
  stays: (e: SongEvent) => boolean = () => false,
): Song => ({
  ...song,
  loop: song.loop && {
    begin: move(song.loop.begin),
    end: move(song.loop.end),
  },
  tracks: song.tracks.map((track) => ({
    ...track,
    notes: track.notes.map(([tick, ...rest]): Note => [move(tick), ...rest]),
    events: track.events.map((e) =>
      stays(e) ? e : { ...e, tick: move(e.tick) },
    ),
  })),
})

const insertTime = (song: Song, { at, length }: EditOf<"insertTime">): Song =>
  moveTicks(
    song,
    (tick) => (tick >= at ? tick + length : tick),
    // The song still needs its instruments and its tempo from the start
    (e) => e.tick === 0 && LASTING.has(e.subtype),
  )

// What the removed range sets still counts after it, unless something at its
// end sets it again
const cutEvents = (
  events: SongEvent[],
  { from, to }: { from: number; to: number },
): SongEvent[] => {
  const setAtEnd = new Set(events.filter((e) => e.tick === to).map(kindOf))
  const last = new Map(
    events
      .filter((e) => e.tick >= from && e.tick < to && LASTING.has(e.subtype))
      .filter((e) => !setAtEnd.has(kindOf(e)))
      .map((e) => [kindOf(e), e]),
  )
  return events.filter(
    (e) => e.tick < from || e.tick >= to || last.get(kindOf(e)) === e,
  )
}

const deleteTime = (song: Song, { from, to }: EditOf<"deleteTime">): Song => {
  checkRange({ from, to })
  const cut: Song = {
    ...song,
    tracks: song.tracks.map((track) => ({
      ...track,
      notes: track.notes.filter(([tick]) => tick < from || tick >= to),
      events: cutEvents(track.events, { from, to }),
    })),
  }
  const moved = moveTicks(cut, (tick) =>
    tick < from ? tick : Math.max(tick - (to - from), from),
  )
  const { loop } = moved
  return { ...moved, loop: loop && loop.begin < loop.end ? loop : null }
}

const applyEdit = (song: Song, edit: Edit): Song => {
  switch (edit.op) {
    case "replace":
      return replace(song, edit)
    case "transform":
      return transform(song, edit)
    case "copy":
      return copy(song, edit)
    case "insertTime":
      return insertTime(song, edit)
    case "deleteTime":
      return deleteTime(song, edit)
    case "addTrack": {
      const { track, at = song.tracks.length } = edit
      if (track.channel === undefined) {
        throw new EditError("The new track needs a channel")
      }
      return {
        ...song,
        tracks: song.tracks.toSpliced(Math.max(at, 1), 0, track),
      }
    }
    case "updateTrack": {
      const { op: _op, track, ...fields } = edit
      getInstrumentTrack(song, track)
      return updateTrack(song, track, (old) => ({ ...old, ...fields }))
    }
    case "moveTrack": {
      const track = getInstrumentTrack(song, edit.track)
      getInstrumentTrack(song, edit.at)
      return {
        ...song,
        tracks: song.tracks
          .toSpliced(edit.track, 1)
          .toSpliced(edit.at, 0, track),
      }
    }
    case "removeTrack":
      getInstrumentTrack(song, edit.track)
      return { ...song, tracks: song.tracks.toSpliced(edit.track, 1) }
    case "updateSong":
      return {
        ...song,
        ...(edit.name !== undefined && { name: edit.name }),
        ...(edit.loop !== undefined && { loop: edit.loop }),
      }
  }
}

const checkSize = (song: Song) => {
  const count = countItems(song)
  if (count > MAX_ITEMS) {
    throw new EditError(
      `The song would have ${count} notes and events. ${MAX_ITEMS} are possible.`,
    )
  }
  const bytes = song.tracks.reduce((sum, t) => sum + estimateBytes(t), 0)
  if (bytes > MAX_MIDI_BYTES) {
    throw new EditError(
      "The song would be too large. Leave out some notes or events.",
    )
  }
  if (getLastTick(song) > MAX_TICK || song.tracks.length > MAX_TRACKS) {
    throw new EditError(
      "The song would become too long, or have too many tracks",
    )
  }
  return song
}

/**
 * Every edit goes through the whole song. Limits how long one request keeps the
 * others waiting, and is far more than usual edits need.
 */
const MAX_WORK = 4_000_000

/** Applies the edits one after another. Throws an EditError if one does not fit. */
export const editSong = (song: Song, edits: Edit[]): Song => {
  let work = 0
  return edits.reduce((song, edit, i) => {
    try {
      work += countItems(song)
      if (work > MAX_WORK) {
        throw new EditError(
          "These are too many edits at once for a song of this size. Send fewer of them.",
        )
      }
      return checkSize(normalizeSong(applyEdit(song, edit)))
    } catch (e) {
      throw e instanceof EditError
        ? new EditError(`edits[${i}] (${edit.op}): ${e.message}`)
        : e
    }
  }, song)
}
