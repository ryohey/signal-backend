import { type AnyEvent, read, write } from "midifile-ts"
import { describe, expect, test } from "vitest"
import { z } from "zod"
import { EditError, editSong, editsSchema } from "./edit.js"
import { songFromMidi } from "./fromMidi.js"
import {
  getLastTick,
  normalizeSong,
  type Song,
  songSchema,
  toSeconds,
} from "./song.js"
import { songToMidi } from "./toMidi.js"

const parse = (song: z.input<typeof songSchema>): Song =>
  normalizeSong(songSchema.parse(song))

const createSong = () =>
  parse({
    name: "朝の歌",
    tracks: [
      {
        events: [
          { tick: 0, subtype: "setTempo", bpm: 90 },
          {
            tick: 0,
            subtype: "timeSignature",
            numerator: 3,
            denominator: 4,
          },
        ],
      },
      {
        name: "Piano",
        channel: 0,
        notes: [
          [480, 480, 64, 90],
          [0, 480, 60, 100],
          [960, 480, 67, 80],
        ],
        events: [
          { tick: 0, subtype: "programChange", value: 4 },
          { tick: 0, subtype: "controller", controllerType: 7, value: 100 },
          { tick: 0, subtype: "controller", controllerType: 11, value: 127 },
          { tick: 960, subtype: "controller", controllerType: 11, value: 60 },
        ],
      },
    ],
  })

const edit = (song: Song, ...edits: z.input<typeof editsSchema>) =>
  editSong(song, editsSchema.parse(edits))

/** Without the end, and with ticks from the start */
const readTracks = (song: Song) =>
  read(songToMidi(song)).tracks.map((events) => {
    let tick = 0
    return events.flatMap(({ deltaTime, ...e }: AnyEvent) => {
      tick += deltaTime
      return "subtype" in e && e.subtype === "endOfTrack"
        ? []
        : [{ tick, ...e }]
    })
  })

describe("format", () => {
  test("sorts, and fills in what was left out", () => {
    const { timebase, loop, tracks } = createSong()
    expect({ timebase, loop }).toEqual({ timebase: 480, loop: null })
    expect(tracks[1]?.notes.map(([tick]) => tick)).toEqual([0, 480, 960])
    expect(tracks[0]?.events[1]).toMatchObject({
      metronome: 24,
      thirtyseconds: 8,
    })
  })

  test("adds a conductor track, and moves tempos to it", () => {
    const { tracks } = parse({
      name: "",
      tracks: [
        {
          name: "Bass",
          channel: 2,
          notes: [[0, 1, 40, 1]],
          events: [{ tick: 0, subtype: "setTempo", bpm: 200 }],
        },
      ],
    })
    expect(tracks).toHaveLength(2)
    expect(tracks[0]?.events).toEqual([
      { tick: 0, subtype: "setTempo", bpm: 200 },
    ])
    expect(tracks[1]).toMatchObject({ name: "Bass", events: [] })
  })

  test.each([
    [{ tick: 0, subtype: "controller", value: 1 }, "controllerType"],
    [{ tick: 0, subtype: "programChange", value: 128 }, "127"],
    [{ tick: 0, subtype: "setTempo", bpm: 120, value: 1 }, "value"],
  ])("explains what is wrong with %j", (event, message) => {
    const result = songSchema.safeParse({
      name: "",
      tracks: [{ channel: 0, events: [event] }],
    })
    expect(result.error?.message).toContain(message)
  })

  test("explains what is wrong with a note", () => {
    const result = songSchema.safeParse({
      name: "",
      tracks: [{ channel: 0, notes: [[0, 0, 60, 100]] }],
    })
    expect(result.error?.message).toContain("duration has to be from 1")
  })

  test("the schema for AIs stays simple", () => {
    const json = JSON.stringify([
      z.toJSONSchema(songSchema, { io: "input" }),
      z.toJSONSchema(editsSchema, { io: "input" }),
    ])
    // Not every host understands these
    expect(json).not.toContain("prefixItems")
    expect(json).not.toContain('"allOf"')
    expect(json.length).toBeLessThan(20_000)
  })

  test("knows how long a song is, with changes of the tempo", () => {
    const song = edit(createSong(), {
      op: "replace",
      track: 0,
      from: 480,
      to: 481,
      events: [{ tick: 480, subtype: "setTempo", bpm: 60 }],
    })
    // Only the tempo at tick 480 is new
    expect(song.tracks[0]?.events).toHaveLength(3)
    expect(getLastTick(song)).toBe(1440)
    expect(toSeconds(song, 1440)).toBeCloseTo(60 / 90 + 2)
  })
})

describe("MIDI file", () => {
  test("has everything of the song", () => {
    const song = {
      ...createSong(),
      loop: { begin: 0, end: 960 },
    }
    const midi = read(songToMidi(song))
    expect(midi.header).toMatchObject({ formatType: 1, ticksPerBeat: 480 })

    const [conductor, piano] = readTracks(song)
    expect(conductor).toMatchObject([
      {
        subtype: "trackName",
        text: Buffer.from("朝の歌").toString("latin1"),
      },
      { subtype: "setTempo", microsecondsPerBeat: 666667 },
      { subtype: "timeSignature", numerator: 3, denominator: 4 },
      { tick: 0, subtype: "marker", text: "loopStart" },
      { tick: 960, subtype: "marker", text: "loopEnd" },
    ])
    expect(piano).toMatchObject([
      { subtype: "trackName", text: "Piano" },
      { subtype: "programChange", value: 4 },
      { subtype: "controller", controllerType: 7 },
      { subtype: "controller", controllerType: 11 },
      { tick: 0, subtype: "noteOn", noteNumber: 60, velocity: 100 },
      { tick: 480, subtype: "noteOff", noteNumber: 60 },
      { tick: 480, subtype: "noteOn", noteNumber: 64 },
      { tick: 960, subtype: "controller", value: 60 },
      { tick: 960, subtype: "noteOff", noteNumber: 64 },
      { tick: 960, subtype: "noteOn", noteNumber: 67 },
      { tick: 1440, subtype: "noteOff", noteNumber: 67 },
    ])
  })

  test("holds every kind of event", () => {
    const events = [
      { subtype: "controller", controllerType: 74, value: 1 },
      { subtype: "programChange", value: 2 },
      { subtype: "pitchBend", value: 16383 },
      { subtype: "channelAftertouch", amount: 3 },
      { subtype: "noteAftertouch", noteNumber: 60, amount: 4 },
      { subtype: "keySignature", key: -3, scale: 1 },
      { subtype: "lyrics", text: "la" },
      { subtype: "marker", text: "A" },
      { subtype: "cuePoint", text: "B" },
      { subtype: "text", text: "C" },
      { subtype: "copyrightNotice", text: "D" },
      { subtype: "instrumentName", text: "E" },
      { subtype: "sequencerSpecific", data: [1, 2, 3] },
      { subtype: "sequenceNumber", number: 300 },
      { subtype: "midiChannelPrefix", value: 5 },
      { subtype: "portPrefix", port: 1 },
      {
        subtype: "smpteOffset",
        ...{ frameRate: 25, hour: 1, min: 2, sec: 3, frame: 4, subframe: 5 },
      },
    ].map((e, i) => ({ ...e, tick: i }))
    const sysEx = [
      { tick: 90, subtype: "sysEx", data: [126, 127, 9, 1, 247] },
      { tick: 91, subtype: "dividedSysEx", data: [1, 247] },
    ]
    const song = parse({
      name: "",
      tracks: [
        {},
        { channel: 3, events: [...events, ...sysEx] as never, notes: [] },
      ],
    })
    const [, track] = readTracks(song)
    expect(track).toMatchObject([
      { subtype: "trackName" },
      ...events,
      { tick: 90, type: "sysEx", data: [126, 127, 9, 1, 247] },
      { tick: 91, type: "dividedSysEx", data: [1, 247] },
    ])
  })

  test("sends a bank select before its program change", () => {
    const song = parse({
      name: "",
      tracks: [
        {
          channel: 0,
          events: [
            { tick: 0, subtype: "programChange", value: 8 },
            { tick: 0, subtype: "controller", controllerType: 0, value: 1 },
          ],
        },
      ],
    })
    expect(readTracks(song)[1]?.slice(1)).toMatchObject([
      { subtype: "controller" },
      { subtype: "programChange" },
    ])
  })

  test("keeps the channel and the color of an empty track", () => {
    const song = edit(createSong(), {
      op: "addTrack",
      track: { name: "New", channel: 9, color: "#112233" },
    })
    expect(readTracks(song)[2]).toMatchObject([
      { subtype: "trackName", text: "New" },
      {
        subtype: "sequencerSpecific",
        data: [83, 105, 103, 110, 1, 255, 0x33, 0x22, 0x11],
      },
      { subtype: "programChange", channel: 9 },
    ])
  })
})

describe("limits of edits", () => {
  const withEvents = (...events: Song["tracks"][number]["events"]) =>
    parse({ name: "", tracks: [{}, { channel: 0, events }] })
  const copies = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      op: "copy" as const,
      track: 1,
      from: 0,
      to: 256 ** i,
      at: 256 ** i,
      times: 255,
    }))

  test("counts texts and bytes, and not only events", () => {
    const text = { tick: 0, subtype: "text", text: "a".repeat(10000) } as const
    const data = {
      tick: 0,
      subtype: "sysEx",
      data: Array(10000).fill(1),
    } as const
    for (const e of [text, data]) {
      expect(() => edit(withEvents(e), ...copies(1))).toThrow("too large")
      expect(() => edit(withEvents(e), ...copies(2))).toThrow("too large")
    }
    expect(
      eventsCount(edit(withEvents({ ...text, text: "a" }), ...copies(1))),
    ).toBe(256)
  })

  test("refuses very many edits of a large song at once", () => {
    const notes = Array.from({ length: 50_000 }, (_, i) => [i, 1, 60, 100])
    const song = parse({ name: "", tracks: [{}, { channel: 0, notes }] })
    const transform = { op: "transform" as const, tracks: [1] }
    expect(() => edit(song, transform, transform)).not.toThrow()
    expect(() => edit(song, ...Array(200).fill(transform))).toThrow(
      "too many edits",
    )
  })

  const eventsCount = (song: Song) => song.tracks[1]?.events.length
})

test("reads a file with very many notes on one key fast", () => {
  const count = 100_000
  const event = (subtype: "noteOn" | "noteOff") =>
    ({
      type: "channel",
      subtype,
      deltaTime: 0,
      channel: 0,
      noteNumber: 60,
      velocity: 9,
    }) as const
  const midi = write(
    [
      [
        ...Array(count).fill(event("noteOn")),
        ...Array(count).fill(event("noteOff")),
      ],
    ],
    480,
  )
  const start = performance.now()
  expect(songFromMidi("", midi).tracks[1]?.notes).toHaveLength(count)
  expect(performance.now() - start).toBeLessThan(3000)
})

describe("edits", () => {
  const notesOf = (song: Song, track = 1) => song.tracks[track]?.notes
  const eventsOf = (song: Song, track = 1) => song.tracks[track]?.events

  test("replaces notes in a range, and nothing else", () => {
    const song = createSong()
    const edited = edit(song, {
      op: "replace",
      track: 1,
      from: 480,
      to: 960,
      notes: [[720, 240, 65, 70]],
    })
    expect(notesOf(edited)).toEqual([
      [0, 480, 60, 100],
      [720, 240, 65, 70],
      [960, 480, 67, 80],
    ])
    expect(eventsOf(edited)).toEqual(eventsOf(song))
    // The old version is still there
    expect(song).toEqual(createSong())
  })

  test("replaces only the same controller", () => {
    const edited = edit(createSong(), {
      op: "replace",
      track: 1,
      from: 0,
      to: 1920,
      events: [
        { tick: 240, subtype: "controller", controllerType: 11, value: 1 },
      ],
      removeEvents: ["programChange"],
    })
    expect(eventsOf(edited)).toEqual([
      { tick: 0, subtype: "controller", controllerType: 7, value: 100 },
      { tick: 240, subtype: "controller", controllerType: 11, value: 1 },
    ])
  })

  test("transposes, quantizes, moves and scales", () => {
    const edited = edit(
      createSong(),
      { op: "transform", tracks: [1], from: 480, transpose: 12, velocity: 2 },
      { op: "transform", tracks: [1], shift: 50 },
      { op: "transform", tracks: [1], quantize: 240 },
    )
    expect(notesOf(edited)).toEqual([
      [0, 480, 60, 100],
      [480, 480, 76, 127],
      [960, 480, 79, 127],
    ])
  })

  test("copies a range over what is there", () => {
    const edited = edit(createSong(), {
      ...{ op: "copy", track: 1, from: 0, to: 480, at: 960, times: 2 },
    })
    expect(notesOf(edited)).toEqual([
      [0, 480, 60, 100],
      [480, 480, 64, 90],
      [960, 480, 60, 100],
      [1440, 480, 60, 100],
    ])
    expect(
      eventsOf(edited)?.filter((e) => e.subtype === "programChange"),
    ).toHaveLength(3)
  })

  test("inserts time, and keeps what is set at the start", () => {
    const edited = edit(createSong(), {
      ...{ op: "insertTime", at: 0, length: 1920 },
    })
    expect(notesOf(edited)?.[0]).toEqual([1920, 480, 60, 100])
    expect(eventsOf(edited, 0)?.map(({ tick }) => tick)).toEqual([0, 0])
    expect(eventsOf(edited)?.map(({ tick }) => tick)).toEqual([0, 0, 0, 2880])
  })

  test("deletes time, and keeps what the range has set", () => {
    const edited = edit(createSong(), {
      ...{ op: "deleteTime", from: 0, to: 960 },
    })
    expect(notesOf(edited)).toEqual([[0, 480, 67, 80]])
    expect(eventsOf(edited)).toEqual([
      { tick: 0, subtype: "programChange", value: 4 },
      { tick: 0, subtype: "controller", controllerType: 7, value: 100 },
      { tick: 0, subtype: "controller", controllerType: 11, value: 60 },
    ])
  })

  test("adds, changes, moves and removes tracks", () => {
    const names = (song: Song) => song.tracks.map(({ name }) => name)
    const added = edit(
      createSong(),
      { op: "addTrack", track: { name: "Bass", channel: 1 } },
      { op: "addTrack", track: { name: "Drums", channel: 9 }, at: 1 },
    )
    expect(names(added)).toEqual(["", "Drums", "Piano", "Bass"])
    expect(names(edit(added, { op: "moveTrack", track: 3, at: 1 }))).toEqual([
      "",
      "Bass",
      "Drums",
      "Piano",
    ])
    const changed = edit(
      added,
      { op: "removeTrack", track: 1 },
      { op: "updateTrack", track: 1, name: "Organ", channel: 5 },
      { op: "updateSong", name: "New", loop: { begin: 0, end: 480 } },
    )
    expect(names(changed)).toEqual(["", "Organ", "Bass"])
    expect(changed).toMatchObject({ name: "New", loop: { end: 480 } })
    expect(changed.tracks[1]).toMatchObject({ channel: 5 })
    expect(notesOf(changed)).toHaveLength(3)
  })

  test.each<[string, z.input<typeof editsSchema>[number]]>([
    ["no track 7", { op: "removeTrack", track: 7 }],
    ["conductor", { op: "removeTrack", track: 0 }],
    [
      "outside of the range",
      { op: "replace", track: 1, from: 480, to: 960, notes: [[0, 1, 1, 1]] },
    ],
    ["0 to 127", { op: "transform", tracks: [1], transpose: 100 }],
    ["before", { op: "deleteTime", from: 5, to: 5 }],
  ])("explains a wrong edit: %s", (message, wrong) => {
    expect(() => edit(createSong(), wrong)).toThrow(EditError)
    expect(() => edit(createSong(), wrong)).toThrow(message)
  })

  test("does not let a song grow without end", () => {
    const double = (i: number) =>
      ({
        op: "copy",
        track: 1,
        from: 0,
        to: 1440 * 2 ** i,
        at: 1440 * 2 ** i,
      }) as const
    const edits = Array.from({ length: 17 }, (_, i) => double(i))
    expect(() => edit(createSong(), ...edits)).toThrow("are possible")
  })
})

describe("reading a MIDI file", () => {
  const readBack = (song: Song) => songFromMidi(song.name, songToMidi(song))

  test("gives back the same song", () => {
    const song = parse({
      name: "朝の歌",
      timebase: 960,
      loop: { begin: 960, end: 1920 },
      tracks: [
        {
          events: [
            ...[90, 61.7, 133.333, 999.5, 4].map((bpm, i) => ({
              tick: i * 960,
              subtype: "setTempo" as const,
              bpm,
            })),
            { tick: 0, subtype: "timeSignature", numerator: 7, denominator: 8 },
            { tick: 0, subtype: "keySignature", key: -3, scale: 1 },
            { tick: 960, subtype: "marker", text: "サビ" },
            { tick: 0, subtype: "copyrightNotice", text: "© écran" },
          ],
        },
        {
          name: "ピアノ",
          channel: 3,
          color: "#12abef",
          notes: [
            [0, 960, 60, 100],
            [960, 1, 60, 1],
            [960, 480, 64, 127],
          ],
          events: [
            { tick: 0, subtype: "controller", controllerType: 0, value: 8 },
            { tick: 0, subtype: "programChange", value: 4 },
            { tick: 0, subtype: "sysEx", data: [0x7e, 0x7f, 9, 1, 0xf7] },
            { tick: 5, subtype: "pitchBend", value: 16383 },
            { tick: 6, subtype: "channelAftertouch", amount: 3 },
            { tick: 7, subtype: "noteAftertouch", noteNumber: 60, amount: 9 },
            { tick: 960, subtype: "lyrics", text: "あ" },
            { tick: 961, subtype: "sequencerSpecific", data: [1, 2, 3] },
          ],
        },
        {
          name: "Empty",
          channel: 9,
          events: [{ tick: 0, subtype: "programChange", value: 0 }],
        },
      ],
    })
    expect(readBack(song)).toEqual(song)
  })

  const text = (subtype: "trackName" | "text" | "marker", text: string) =>
    ({ deltaTime: 0, type: "meta", subtype, text }) as const
  const note = (channel: number, noteNumber = 60) =>
    [
      {
        deltaTime: 0,
        type: "channel",
        subtype: "noteOn",
        channel,
        noteNumber,
        velocity: 90,
      },
      {
        deltaTime: 10,
        type: "channel",
        subtype: "noteOff",
        channel,
        noteNumber,
        velocity: 0,
      },
    ] as const

  test("keeps tracks that have no channel as texts", () => {
    const { name, tracks } = songFromMidi(
      "Title",
      write([
        [text("trackName", "Old title")],
        [text("trackName", "Lead"), ...note(2)],
        [text("trackName", "Written by Alice")],
      ]),
    )
    expect(name).toBe("Title")
    expect(tracks).toMatchObject([
      {
        notes: [],
        events: [{ tick: 0, subtype: "text", text: "Written by Alice" }],
      },
      { name: "Lead", channel: 2, notes: [[0, 10, 60, 90]] },
    ])
    expect(tracks).toHaveLength(2)
  })

  test("splits a file with a single track by channel", () => {
    const file = write([[...note(9), ...note(1, 62)]])
    // The format is the second number of the header
    file[9] = 0
    expect(songFromMidi("", file).tracks).toMatchObject([
      { notes: [] },
      { channel: 1, notes: [[10, 10, 62, 90]] },
      { channel: 9, notes: [[0, 10, 60, 90]] },
    ])
  })

  test("reads the texts of old files", () => {
    // 朝のうた in Shift_JIS, and é in Latin-1
    const japanese = "\x92\xa9\x82\xcc\x82\xa4\x82\xbd"
    const { tracks } = songFromMidi(
      "",
      write([[text("text", japanese), text("text", "\xe9cran")], [...note(0)]]),
    )
    expect(tracks[0]?.events).toMatchObject([
      { text: "朝のうた" },
      { text: "écran" },
    ])
  })

  test("takes the end of the song for a loop without an end", () => {
    const { loop, tracks } = songFromMidi(
      "",
      write([[text("marker", "LoopStart")], [...note(0), ...note(0)]]),
    )
    expect(loop).toEqual({ begin: 0, end: 20 })
    expect(tracks[0]?.events).toEqual([])
  })

  test("refuses what is no MIDI file", () => {
    expect(() => songFromMidi("", new Uint8Array([1, 2, 3]))).toThrow()
  })
})
