import { deleteApp, initializeApp } from "firebase-admin/app"
import { getFirestore, Timestamp } from "firebase-admin/firestore"
import { read } from "midifile-ts"
import { afterAll, beforeEach, expect, test } from "vitest"
import { createApp } from "../app.js"

// Runs against the Firestore emulator, see the test script
const firebase = initializeApp({ projectId: "demo-signal" }, "mcp-test")
const db = getFirestore(firebase)
const app = createApp({
  db,
  auth: undefined as never,
  urls: {
    api: "https://api.test/api",
    editor: "https://signal.test/edit",
    connect: "https://signal.test/connect",
    issuer: "https://signal.test",
  },
})

beforeEach(async () => {
  await db.recursiveDelete(db.collection("songs"))
  await db.recursiveDelete(db.collection("songData"))
})
afterAll(() => deleteApp(firebase))

const PROTOCOL = "2025-11-25"

/** Sends a message like the servers of ChatGPT and Claude */
const send = async (method: string, params: object = {}) => {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  expect(res.status).toBe(200)
  const text = await res.text()
  const json = /^data: (.+)$/m.exec(text)?.[1] ?? text
  return JSON.parse(json).result
}

const call = (name: string, args: object) =>
  send("tools/call", { name, arguments: args })

const song = {
  name: "Night/朝",
  tracks: [
    { events: [{ tick: 0, subtype: "setTempo", bpm: 120 }] },
    {
      name: "Piano",
      channel: 0,
      notes: [
        [0, 480, 60, 100],
        [480, 480, 64, 100],
      ],
      events: [{ tick: 0, subtype: "programChange", value: 0 }],
    },
  ],
}

test("introduces itself", async () => {
  const result = await send("initialize", {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  })
  expect(result.serverInfo.name).toBe("signal")
  expect(result.instructions).toContain("composer")
})

test("lists tools with what the stores ask for", async () => {
  const { tools } = await send("tools/list")
  expect(tools.map((t: { name: string }) => t.name)).toEqual([
    "create_song",
    "edit_song",
    "get_song",
    "list_songs",
    "restore_song",
  ])
  for (const { title, description, annotations } of tools) {
    expect(title).toBeTruthy()
    expect(description).toBeTruthy()
    expect(annotations.readOnlyHint).toBeTypeOf("boolean")
    expect(annotations.destructiveHint).toBeTypeOf("boolean")
    expect(annotations.openWorldHint).toBeTypeOf("boolean")
  }
  // They can replace a song, which may be published
  const replacing = tools.filter(
    (t: {
      annotations: { destructiveHint: boolean; openWorldHint: boolean }
    }) => t.annotations.destructiveHint && t.annotations.openWorldHint,
  )
  expect(replacing.map((t: { name: string }) => t.name)).toEqual([
    "edit_song",
    "restore_song",
  ])
})

test("the tools lead to the player, also with an address from before", async () => {
  const { tools } = await send("tools/list")
  const uri = tools[0]._meta.ui.resourceUri
  for (const address of [uri, "ui://signal/player-0123.html"]) {
    const { contents } = await send("resources/read", { uri: address })
    expect(contents[0]).toMatchObject({
      uri: address,
      mimeType: "text/html;profile=mcp-app",
      _meta: {
        ui: {
          csp: { connectDomains: ["https://api.test", expect.anything()] },
        },
      },
    })
    expect(contents[0].text).toMatch(/^<!doctype html>/i)
  }
})

test("makes a song that the editor can open", async () => {
  const { structuredContent: made, content } = await call("create_song", song)
  expect(JSON.parse(content[0].text)).toEqual(made)
  expect(made).toMatchObject({
    name: "Night/朝",
    seconds: 1,
    last_tick: 960,
    tracks: [
      { index: 0, name: "(conductor)", notes: 0, events: 1 },
      { index: 1, name: "Piano", channel: 0, notes: 2, events: 1 },
    ],
  })

  const { song_id } = made
  expect(made.editor_url).toBe(`https://signal.test/edit?song=${song_id}`)
  expect(made.midi_url).toBe(`https://api.test/api/songs/${song_id}/midi`)

  // What the editor and the player ask for, without an account
  const res = await app.request(`/songs/${song_id}`)
  expect(await res.json()).toMatchObject({
    id: song_id,
    name: "Night/朝",
    isPublic: false,
    author: { id: "", name: null },
  })
  const midi = await app.request(`/songs/${song_id}/midi`)
  expect(midi.headers.get("Content-Type")).toBe("audio/midi")
  expect(midi.headers.get("Access-Control-Allow-Origin")).toBe("*")
  expect(read(new Uint8Array(await midi.arrayBuffer())).tracks).toHaveLength(2)
})

test("every edit makes a new song", async () => {
  const { structuredContent: first } = await call("create_song", song)
  const { structuredContent: second } = await call("edit_song", {
    song_id: first.song_id,
    edits: [{ op: "transform", tracks: [1], transpose: 2 }],
  })
  expect(second.song_id).not.toBe(first.song_id)

  const notes = async (song_id: string) => {
    const { content } = await call("get_song", {
      song_id,
      tracks: [1],
      from: 1,
    })
    return JSON.parse(content[0].text).tracks
  }
  expect(await notes(first.song_id)).toMatchObject([
    { index: 1, name: "Piano", notes: [[480, 480, 64, 100]], events: [] },
  ])
  expect(await notes(second.song_id)).toMatchObject([
    { notes: [[480, 480, 66, 100]] },
  ])
})

test("tells the AI what went wrong", async () => {
  const { structuredContent: made } = await call("create_song", song)
  const expectError = async (name: string, args: object, message: string) => {
    const { isError, content } = await call(name, args)
    expect(isError).toBe(true)
    expect(content[0].text).toContain(message)
  }
  const { song_id } = made
  await expectError(
    "edit_song",
    { song_id, edits: [{ op: "removeTrack", track: 5 }] },
    "edits[0] (removeTrack): There is no track 5",
  )
  await expectError(
    "create_song",
    { ...song, tracks: [{ channel: 16 }] },
    "channel",
  )
  for (const song_id of ["missing", "__id__", "a/b", "x".repeat(20)]) {
    await expectError("get_song", { song_id }, "no song")
  }
  // A song that was not made is not left behind
  expect((await db.collection("songs").get()).size).toBe(1)
})

test("refuses what is too large", async () => {
  const notes = Array.from({ length: 130_000 }, (_, i) => [i * 200, 1, 60, 9])
  const tracks = [{ channel: 0, notes }]
  const { isError, content } = await call("create_song", { name: "", tracks })
  expect(isError).toBe(true)
  expect(content[0].text).toContain("too large")

  const { structuredContent: long } = await call("create_song", {
    name: "",
    tracks: [{ channel: 0, notes: notes.slice(0, 10_000) }],
  })
  const { song_id } = long
  const all = await call("get_song", { song_id })
  expect(all.content[0].text).toContain("shorter range")
  expect((await call("get_song", { song_id, to: 20_000 })).isError).toBeFalsy()
})

test("keeps no connection open", async () => {
  const res = await app.request("/mcp", {
    headers: { Accept: "text/event-stream" },
  })
  expect(res.status).toBe(405)
})

test("reads and edits a copy of a published song, but no private one", async () => {
  const { structuredContent: made } = await call("create_song", song)
  const midi = await app.request(`/songs/${made.song_id}/midi`)
  const data = new Uint8Array(await midi.arrayBuffer())
  const now = Timestamp.now()
  const addSong = async (id: string, isPublic: boolean) => {
    const dataRef = db.doc(`songData/${id}`)
    const common = { userId: "alice", isPublic, createdAt: now, updatedAt: now }
    await dataRef.set({ ...common, data })
    await db.doc(`songs/${id}`).set({ ...common, name: "Hers", dataRef })
  }
  const published = "p".repeat(20)
  const secret = "s".repeat(20)
  await addSong(published, true)
  await addSong(secret, false)

  const { content } = await call("get_song", { song_id: published })
  expect(JSON.parse(content[0].text)).toMatchObject({
    name: "Hers",
    tracks: [{}, { name: "Piano", notes: song.tracks[1]?.notes }],
  })
  const before = await db.doc(`songData/${published}`).get()
  const edits = [{ op: "transform", tracks: [1], transpose: 1 }]
  const { structuredContent: copy } = await call("edit_song", {
    song_id: published,
    edits,
  })
  expect(copy.name).toBe("Hers")
  expect((await db.doc(`songs/${copy.song_id}`).get()).get("userId")).toBe("")
  expect((await db.doc(`songData/${published}`).get()).data()).toEqual(
    before.data(),
  )

  for (const [name, args] of [
    ["get_song", { song_id: secret }],
    ["edit_song", { song_id: secret, edits }],
  ] as const) {
    const { isError, content } = await call(name, args)
    expect(isError).toBe(true)
    expect(content[0].text).toContain("no song")
  }
})

test("explains when a published song is no MIDI file", async () => {
  const id = "b".repeat(20)
  const now = Timestamp.now()
  const common = { userId: "", createdAt: now, updatedAt: now }
  const dataRef = db.doc(`songData/${id}`)
  await dataRef.set({ ...common, data: new Uint8Array([1, 2, 3]) })
  await db.doc(`songs/${id}`).set({ ...common, name: "Broken", dataRef })
  expect((await call("get_song", { song_id: id })).isError).toBe(true)
})
