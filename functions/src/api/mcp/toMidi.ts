import { type AnyEvent, write } from "midifile-ts"
import type { Song, SongEvent, Track } from "./song.js"

type WithTick<T> = T extends unknown
  ? Omit<T, "deltaTime"> & { tick: number }
  : never
type TickedEvent = WithTick<AnyEvent>

// midifile-ts writes one byte per character. The editor reads UTF-8.
const encodeText = (text: string) =>
  Buffer.from(text, "utf8").toString("latin1")

const toMidiEvent = (e: SongEvent, channel: number): TickedEvent => {
  switch (e.subtype) {
    case "controller":
    case "programChange":
    case "pitchBend":
    case "channelAftertouch":
    case "noteAftertouch":
      return { ...e, type: "channel", channel }
    case "setTempo":
      return {
        type: "meta",
        subtype: "setTempo",
        tick: e.tick,
        microsecondsPerBeat: Math.min(
          Math.round(60_000_000 / e.bpm),
          0xff_ff_ff,
        ),
      }
    case "sysEx":
    case "dividedSysEx":
      return { type: e.subtype, tick: e.tick, data: e.data }
    case "text":
    case "copyrightNotice":
    case "instrumentName":
    case "lyrics":
    case "marker":
    case "cuePoint":
      return { ...e, type: "meta", text: encodeText(e.text) }
    default:
      return { ...e, type: "meta" }
  }
}

const isBankSelect = (e: SongEvent) =>
  e.subtype === "controller" &&
  (e.controllerType === 0 || e.controllerType === 32)

// On the same tick, a bank select only counts for a program change after it.
// A system exclusive can be a reset, so nothing moves past one.
const putBanksFirst = (events: SongEvent[]): SongEvent[] => {
  const result: SongEvent[] = []
  let programIndex = -1
  for (const e of events) {
    if (
      result.at(-1)?.tick !== e.tick ||
      e.subtype === "sysEx" ||
      e.subtype === "dividedSysEx"
    ) {
      programIndex = -1
    }
    if (programIndex >= 0 && isBankSelect(e)) {
      result.splice(programIndex++, 0, e)
      continue
    }
    if (programIndex < 0 && e.subtype === "programChange") {
      programIndex = result.length
    }
    result.push(e)
  }
  return result
}

const toDeltaTimes = (events: TickedEvent[]): AnyEvent[] => {
  let last = 0
  return events.map(({ tick, ...e }) => {
    const deltaTime = tick - last
    last = tick
    return { ...e, deltaTime } as AnyEvent
  })
}

// The event of the editor for the color of a track, see signalEvents.ts there
const toColorEvent = (color: string): TickedEvent => {
  const [red = 0, green = 0, blue = 0] = Buffer.from(color.slice(1), "hex")
  return {
    type: "meta",
    subtype: "sequencerSpecific",
    tick: 0,
    data: [...Buffer.from("Sign"), 1, 255, blue, green, red],
  }
}

const trackToMidi = (track: Track, markers: TickedEvent[]): AnyEvent[] => {
  const channel = track.channel ?? 0
  const events = putBanksFirst(track.events).map((e) => toMidiEvent(e, channel))
  // Readers find the channel in the events, so a track needs one of them
  const needsChannel =
    track.channel !== undefined &&
    track.notes.length === 0 &&
    !events.some((e) => e.type === "channel")

  const all: TickedEvent[] = [
    {
      type: "meta",
      subtype: "trackName",
      tick: 0,
      text: encodeText(track.name),
    },
    ...(track.color === undefined ? [] : [toColorEvent(track.color)]),
    ...(needsChannel
      ? [
          {
            type: "channel",
            subtype: "programChange",
            tick: 0,
            channel,
            value: 0,
          } as const,
        ]
      : []),
    ...events,
    ...markers,
    // After the events of the same tick, so that they already count for them.
    // The end of a note comes before the start of the next, as notes are sorted.
    ...track.notes.flatMap(
      ([tick, duration, noteNumber, velocity]): TickedEvent[] => [
        {
          type: "channel",
          subtype: "noteOn",
          tick,
          channel,
          noteNumber,
          velocity,
        },
        {
          type: "channel",
          subtype: "noteOff",
          tick: tick + duration,
          channel,
          noteNumber,
          velocity: 0,
        },
      ],
    ),
  ]
  return [
    ...toDeltaTimes(all.toSorted((a, b) => a.tick - b.tick)),
    { type: "meta", subtype: "endOfTrack", deltaTime: 0 },
  ]
}

/** A MIDI file that the editor opens as the same song */
export const songToMidi = ({
  name,
  timebase,
  loop,
  tracks,
}: Song): Uint8Array =>
  write(
    tracks.map((track, i) =>
      // The conductor track has the title and the loop, as in files of the editor
      i === 0
        ? trackToMidi(
            { ...track, name },
            loop === null
              ? []
              : [
                  {
                    type: "meta",
                    subtype: "marker",
                    tick: loop.begin,
                    text: "loopStart",
                  },
                  {
                    type: "meta",
                    subtype: "marker",
                    tick: loop.end,
                    text: "loopEnd",
                  },
                ],
          )
        : trackToMidi(track, []),
    ),
    timebase,
  )
