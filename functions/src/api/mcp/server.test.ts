import { deleteApp, initializeApp } from "firebase-admin/app"
import { getFirestore, type Timestamp } from "firebase-admin/firestore"
import { read } from "midifile-ts"
import { afterAll, beforeEach, expect, test } from "vitest"
import { createApp } from "../app.js"

// Runs against the Firestore emulator, see the test script
const firebase = initializeApp({ projectId: "demo-signal" }, "mcp-test")
const db = getFirestore(firebase)
const app = createApp({
  db,
  auth: undefined as never,
  urls: { api: "https://api.test/api", editor: "https://signal.test/edit" },
})

beforeEach(() => db.recursiveDelete(db.collection("drafts")))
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
  ])
  for (const { title, description, annotations } of tools) {
    expect(title).toBeTruthy()
    expect(description).toBeTruthy()
    expect(annotations.readOnlyHint).toBeTypeOf("boolean")
    expect(annotations.openWorldHint).toBe(false)
  }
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
  const { structuredContent: draft, content } = await call("create_song", song)
  expect(JSON.parse(content[0].text)).toEqual(draft)
  expect(draft).toMatchObject({
    name: "Night/朝",
    seconds: 1,
    last_tick: 960,
    tracks: [
      { index: 0, name: "(conductor)", notes: 0, events: 1 },
      { index: 1, name: "Piano", channel: 0, notes: 2, events: 1 },
    ],
  })

  const editorUrl = new URL(draft.editor_url)
  expect(editorUrl.origin + editorUrl.pathname).toBe("https://signal.test/edit")
  const midiUrl = editorUrl.searchParams.get("open") ?? ""
  expect(midiUrl).toBe(draft.midi_url)
  expect(decodeURIComponent(midiUrl)).toBe(
    `https://api.test/api/drafts/${draft.song_id}/Night 朝.mid`,
  )

  const res = await app.request(midiUrl.replace("https://api.test/api", ""))
  expect(res.headers.get("Content-Type")).toBe("audio/midi")
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*")
  expect(read(new Uint8Array(await res.arrayBuffer())).tracks).toHaveLength(2)

  const doc = await db.doc(`drafts/${draft.song_id}`).get()
  const expiresAt: Timestamp = doc.get("expiresAt")
  expect((expiresAt.toMillis() - Date.now()) / 86400000).toBeCloseTo(30, 1)
})

test("every edit makes a new draft", async () => {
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
  const { structuredContent: draft } = await call("create_song", song)
  const expectError = async (name: string, args: object, message: string) => {
    const { isError, content } = await call(name, args)
    expect(isError).toBe(true)
    expect(content[0].text).toContain(message)
  }
  const { song_id } = draft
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
    await expectError("get_song", { song_id }, "no draft")
  }
  expect((await app.request("/drafts/missing/a.mid")).status).toBe(404)
  // A song that was not made is not left behind
  expect((await db.collection("drafts").get()).size).toBe(1)
})

test("refuses what is too large", async () => {
  const notes = Array.from({ length: 70_000 }, (_, i) => [i, 1, 60, 100])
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
  expect((await call("get_song", { song_id, to: 100 })).isError).toBeFalsy()
})

test("keeps no connection open", async () => {
  const res = await app.request("/mcp", {
    headers: { Accept: "text/event-stream" },
  })
  expect(res.status).toBe(405)
})
