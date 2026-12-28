import { createHash } from "node:crypto"
import { deleteApp, initializeApp } from "firebase-admin/app"
import type { DecodedIdToken } from "firebase-admin/auth"
import { getFirestore, Timestamp } from "firebase-admin/firestore"
import { afterAll, beforeEach, expect, test, vi } from "vitest"
import { createApp } from "../app.js"

// Runs against the Firestore emulator, see the test script
const firebase = initializeApp({ projectId: "demo-signal" }, "oauth-test")
const db = getFirestore(firebase)

const CLIENT = "https://claude.ai/oauth/client.json"
const REDIRECT = "https://claude.ai/api/mcp/auth_callback"
const RESOURCE = "https://signal.test/mcp"

const app = createApp({
  db,
  auth: {
    verifyIdToken: async (token) =>
      ({
        uid: token.replace("id-", ""),
        name: "",
      }) as unknown as DecodedIdToken,
    deleteUser: async () => {},
    createCustomToken: async (uid) => `sign-in-${uid}`,
  },
  urls: {
    api: "https://api.test/api",
    editor: "https://signal.test/edit",
    connect: "https://signal.test/connect",
    issuer: "https://signal.test",
  },
  loadClient: async (id) =>
    id === CLIENT ? { id, name: "Claude", redirectUris: [REDIRECT] } : null,
})

const COLLECTIONS = [
  "songs",
  "songData",
  "connections",
  "oauthTokens",
  "previews",
  "settings",
  "users",
]

beforeEach(async () => {
  vi.restoreAllMocks()
  for (const name of COLLECTIONS) {
    await db.recursiveDelete(db.collection(name))
  }
})
afterAll(() => deleteApp(firebase))

const VERIFIER = "v".repeat(43)

const accessRequest = {
  response_type: "code",
  client_id: CLIENT,
  redirect_uri: REDIRECT,
  code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
  code_challenge_method: "S256",
  resource: RESOURCE,
  scope: "songs offline_access",
  state: "a&b=c",
}

const as = (user: string) => ({ Authorization: `Bearer id-${user}` })

const allow = (user: string | null, change: object = {}) =>
  app.request("/access-requests", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(user !== null && as(user)),
    },
    body: JSON.stringify({ ...accessRequest, ...change }),
  })

const getCode = async (user: string) => {
  const res = await allow(user)
  expect(res.status).toBe(201)
  const { url } = (await res.json()) as { url: string }
  return new URL(url).searchParams.get("code") ?? ""
}

const requestTokens = async (fields: Record<string, string>) => {
  const res = await app.request("/oauth/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: CLIENT,
      resource: RESOURCE,
      ...fields,
    }),
  })
  expect(res.headers.get("Cache-Control")).toBe("no-store")
  const body = (await res.json()) as {
    access_token: string
    refresh_token: string
    error?: string
  }
  return { status: res.status, body }
}

const exchange = (code: string, change: Record<string, string> = {}) =>
  requestTokens({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
    ...change,
  })

const refresh = (refresh_token: string, change: Record<string, string> = {}) =>
  requestTokens({ grant_type: "refresh_token", refresh_token, ...change })

const connect = async (user: string) => {
  const { status, body } = await exchange(await getCode(user))
  expect(status).toBe(200)
  return body
}

const callMcp = (token: string | null, name: string, args: object, meta = {}) =>
  app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
      ...(token !== null && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: meta },
    }),
  })

const readResult = async (res: Response) => {
  expect(res.status).toBe(200)
  const text = await res.text()
  return JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text).result
}

const call = async (token: string | null, name: string, args: object) =>
  readResult(await callMcp(token, name, args))

const listConnections = async (user: string) => {
  const res = await app.request("/connections", { headers: as(user) })
  return ((await res.json()) as { connections: { id: string }[] }).connections
}

test("tells AI apps how to connect", async () => {
  const get = async (path: string) => (await app.request(path)).json()
  const resource = await get("/.well-known/oauth-protected-resource/mcp")
  expect(resource).toMatchObject({
    resource: RESOURCE,
    authorization_servers: ["https://signal.test"],
  })
  expect(await get("/.well-known/oauth-protected-resource")).toEqual(resource)
  expect(await get("/.well-known/oauth-authorization-server")).toMatchObject({
    issuer: "https://signal.test",
    authorization_endpoint: "https://signal.test/connect",
    token_endpoint: "https://signal.test/oauth/token",
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  })
})

test("a tool that needs an account asks the person to connect", async () => {
  const res = await callMcp(null, "list_songs", {})
  expect(res.status).toBe(401)
  expect(res.headers.get("WWW-Authenticate")).toContain(
    'resource_metadata="https://signal.test/.well-known/oauth-protected-resource/mcp"',
  )

  // ChatGPT expects it in the result
  const meta = { "openai/locale": "ja" }
  const result = await readResult(await callMcp(null, "list_songs", {}, meta))
  expect(result.isError).toBe(true)
  expect(result._meta["mcp/www_authenticate"][0]).toMatch(
    /resource_metadata=.+error=.+error_description=/,
  )

  // A token that is not valid is never the same as none
  const { status } = await callMcp("wrong", "create_song", {})
  expect(status).toBe(401)
})

test("shows who asks, and sends the person back", async () => {
  const query = new URLSearchParams(accessRequest).toString()
  const res = await app.request(`/access-requests?${query}`)
  expect(await res.json()).toEqual({
    name: "Claude",
    host: "claude.ai",
    isLocal: false,
    redirectHost: "claude.ai",
    hasReviewSignIn: false,
    cancelUrl: `${REDIRECT}?error=access_denied&state=a%26b%3Dc&iss=https%3A%2F%2Fsignal.test`,
  })

  const { url } = (await (await allow("alice")).json()) as { url: string }
  const { origin, pathname, searchParams } = new URL(url)
  expect(origin + pathname).toBe(REDIRECT)
  expect(searchParams.get("state")).toBe("a&b=c")
  expect(searchParams.get("iss")).toBe("https://signal.test")
})

test.each([
  { client_id: "https://evil.test/client.json" },
  { redirect_uri: "https://evil.test/callback" },
  { resource: "https://evil.test/mcp" },
  { response_type: "token" },
  { code_challenge_method: "plain" },
  { code_challenge: "" },
])("refuses a request with %j", async (change) => {
  expect((await allow("alice", change)).status).toBe(400)
  const query = new URLSearchParams({ ...accessRequest, ...change })
  const res = await app.request(`/access-requests?${query}`)
  expect(res.status).toBe(400)
  expect((await db.collection("oauthTokens").get()).size).toBe(0)
})

test.each([undefined, ""])(
  "connects without a resource (%j)",
  async (resource) => {
    const { resource: _, ...rest } = accessRequest
    const query = new URLSearchParams({
      ...rest,
      ...(resource !== undefined && { resource }),
    })
    expect((await app.request(`/access-requests?${query}`)).status).toBe(200)

    const res = await allow("alice", { resource })
    expect(res.status).toBe(201)
    const { url } = (await res.json()) as { url: string }
    const code = new URL(url).searchParams.get("code") ?? ""
    expect((await exchange(code)).status).toBe(200)
  },
)

test("only the person can allow it", async () => {
  expect((await allow(null)).status).toBe(401)
})

test("a code needs the same app, address and secret", async () => {
  const code = await getCode("alice")
  const changes: Record<string, string>[] = [
    { code: "x" },
    { client_id: "https://claude.ai/other.json" },
    { redirect_uri: "https://claude.ai/other" },
    { code_verifier: "w".repeat(43) },
  ]
  for (const change of changes) {
    const { status, body } = await exchange(code, change)
    expect({ status, error: body.error }).toEqual({
      status: 400,
      error: "invalid_grant",
    })
  }
  const other = await exchange(code, { resource: "https://evil.test/mcp" })
  expect(other.body.error).toBe("invalid_target")
  expect((await exchange(code)).status).toBe(200)
})

test("a code that is used twice ends the connection", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const code = await getCode("alice")
  const { body } = await exchange(code)
  expect((await exchange(code)).body.error).toBe("invalid_grant")
  expect((await callMcp(body.access_token, "list_songs", {})).status).toBe(401)
  expect((await refresh(body.refresh_token)).body.error).toBe("invalid_grant")
})

test("the app stays connected with new tokens", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const first = await connect("alice")
  const { status, body: second } = await refresh(first.refresh_token)
  expect(status).toBe(200)
  expect(second.refresh_token).not.toBe(first.refresh_token)
  expect((await callMcp(second.access_token, "list_songs", {})).status).toBe(
    200,
  )
  const client_id = "https://claude.ai/other.json"
  expect((await refresh(second.refresh_token, { client_id })).status).toBe(400)

  // The answer may not have arrived
  expect((await refresh(first.refresh_token)).status).toBe(200)
  // But later it is somebody else
  const old = createHash("sha256").update(first.refresh_token).digest("hex")
  await db
    .doc(`oauthTokens/${old}`)
    .update({ usedAt: Timestamp.fromMillis(Date.now() - 120_000) })
  expect((await refresh(first.refresh_token)).body.error).toBe("invalid_grant")
  expect((await callMcp(second.access_token, "list_songs", {})).status).toBe(
    401,
  )
  expect(await listConnections("alice")).toEqual([])
})

test("tokens expire, and are not stored as they are", async () => {
  const { access_token, refresh_token } = await connect("alice")
  const { docs } = await db.collection("oauthTokens").get()
  const stored = JSON.stringify(docs.map((doc) => [doc.id, doc.data()]))
  expect(stored).not.toContain(access_token)
  expect(stored).not.toContain(refresh_token)
  // A refresh token is no access token
  expect((await callMcp(refresh_token, "list_songs", {})).status).toBe(401)

  const expiresAt = Timestamp.fromMillis(Date.now() - 1)
  await Promise.all(docs.map(({ ref }) => ref.update({ expiresAt })))
  expect((await callMcp(access_token, "list_songs", {})).status).toBe(401)
  expect((await refresh(refresh_token)).status).toBe(400)
})

test("people see their connections, and can end them", async () => {
  const alice = await connect("alice")
  const bob = await connect("bob")
  // Connecting again does not add another one
  await connect("alice")
  const [connection, ...others] = await listConnections("alice")
  expect(others).toEqual([])
  expect(connection).toMatchObject({ name: "Claude", host: "claude.ai" })

  const end = (user: string) =>
    app.request(`/connections/${connection?.id}`, {
      method: "DELETE",
      headers: as(user),
    })
  expect((await end("bob")).status).toBe(404)
  expect((await end("alice")).status).toBe(204)
  expect((await callMcp(alice.access_token, "list_songs", {})).status).toBe(401)
  expect((await refresh(alice.refresh_token)).status).toBe(400)
  expect((await callMcp(bob.access_token, "list_songs", {})).status).toBe(200)
})

const song = {
  name: "Mine",
  tracks: [{ name: "Piano", channel: 0, notes: [[0, 480, 60, 100]] }],
}
const up = [{ op: "transform", tracks: [1], transpose: 1 }]

const getNote = async (token: string | null, song_id: string) => {
  const { content } = await call(token, "get_song", { song_id })
  return JSON.parse(content[0].text).tracks[1].notes[0][2]
}

const loadPreview = async (url: string) => {
  const res = await app.request(url.replace("https://api.test/api", ""))
  return res.status
}

test("changes a song of the person in place, and goes back", async () => {
  const { access_token: token } = await connect("alice")
  const made = await call(token, "create_song", song)
  const { song_id, updated_at, saved_in, midi_url } = made.structuredContent
  expect(saved_in).toBe("account")
  const doc = await db.doc(`songs/${song_id}`).get()
  expect(doc.data()).toMatchObject({ userId: "alice", name: "Mine" })
  expect(doc.data()).not.toHaveProperty("expiresAt")

  const edited = await call(token, "edit_song", {
    song_id,
    if_updated_at: updated_at,
    edits: [...up, { op: "updateSong", name: "New" }],
  })
  expect(edited.structuredContent).toMatchObject({ song_id, name: "New" })
  expect(await getNote(token, song_id)).toBe(61)
  // The player from before still plays what it showed
  expect(await loadPreview(midi_url)).toBe(200)
  expect(await loadPreview(edited.structuredContent.midi_url)).toBe(200)

  const list = await call(token, "list_songs", {})
  expect(JSON.parse(list.content[0].text).songs).toEqual([
    {
      song_id,
      name: "New",
      updated_at: edited.structuredContent.updated_at,
      is_published: false,
      editor_url: `https://signal.test/edit?song=${song_id}`,
    },
  ])

  // What the AI knows is old
  const late = await call(token, "edit_song", {
    song_id,
    if_updated_at: updated_at,
    edits: up,
  })
  expect(late.isError).toBe(true)

  const { previous_version: version } = edited.structuredContent
  const restored = await call(token, "restore_song", { song_id, version })
  expect(restored.structuredContent).toMatchObject({ song_id, name: "Mine" })
  expect(await getNote(token, song_id)).toBe(60)
  const again = restored.structuredContent.previous_version
  await call(token, "restore_song", { song_id, version: again })
  expect(await getNote(token, song_id)).toBe(61)
})

const listVersions = async (id: string) => {
  const res = await app.request(`/songs/${id}/versions`, {
    headers: as("alice"),
  })
  const { versions } = (await res.json()) as {
    versions: { id: string; name: string; kind: string }[]
  }
  return versions
}

test("edits of an AI are in the version history of the editor", async () => {
  const { access_token: token } = await connect("alice")
  const { structuredContent: made } = await call(token, "create_song", song)
  const { song_id } = made
  const { structuredContent: edited } = await call(token, "edit_song", {
    song_id,
    edits: [{ op: "updateSong", name: "New" }],
  })
  const { structuredContent: restored } = await call(token, "restore_song", {
    song_id,
    version: edited.previous_version,
  })
  const versions = await listVersions(song_id)
  expect(versions.map(({ name, kind }) => `${kind} ${name}`)).toEqual([
    "manual Mine",
    "manual New",
    "manual Mine",
  ])
  expect(versions[1]?.id).toBe(restored.previous_version)
  expect(versions[2]?.id).toBe(edited.previous_version)

  // Without the song, nothing is left that the player could load
  expect(await loadPreview(edited.midi_url)).toBe(200)
  const res = await app.request(`/songs/${song_id}`, {
    method: "DELETE",
    headers: as("alice"),
  })
  expect(res.status).toBe(204)
  expect((await db.collection("songData").get()).size).toBe(0)
  expect(await loadPreview(edited.midi_url)).toBe(404)
})

test("an edit keeps what an editor saved without the history", async () => {
  const { access_token: token } = await connect("alice")
  const { structuredContent: made } = await call(token, "create_song", song)
  const { song_id } = made
  // Older editors write to Firestore themselves
  const ref = db.doc(`songs/${song_id}`)
  const updatedAt = Timestamp.fromMillis(Date.now() + 5)
  const midi = (await (await ref.get()).get("dataRef").get()).get("data")
  await ref.update({ name: "By hand", updatedAt })
  await (await ref.get()).get("dataRef").update({ data: midi, updatedAt })

  await new Promise((resolve) => setTimeout(resolve, 10))
  const { structuredContent: edited } = await call(token, "edit_song", {
    song_id,
    edits: [{ op: "updateSong", name: "New" }],
  })
  const versions = await listVersions(song_id)
  expect(versions.map(({ name }) => name)).toEqual(["New", "By hand", "Mine"])
  expect(edited.previous_version).toBe(versions[1]?.id)
})

test("keeps a published song public, and its history private", async () => {
  const { access_token: token } = await connect("alice")
  const { structuredContent } = await call(token, "create_song", song)
  const { song_id } = structuredContent
  await app.request(`/songs/${song_id}/publish`, {
    method: "POST",
    headers: as("alice"),
  })
  await call(token, "edit_song", { song_id, edits: up })
  expect((await app.request(`/songs/${song_id}/midi`)).status).toBe(200)
  const [version] = await listVersions(song_id)
  const path = `/songs/${song_id}/versions/${version?.id}`
  expect((await app.request(path)).status).toBe(401)
  expect((await app.request(path, { headers: as("bob") })).status).toBe(404)
  expect((await app.request(path, { headers: as("alice") })).status).toBe(200)
})

test("the songs of others stay as they are", async () => {
  const alice = await connect("alice")
  const bob = await connect("bob")
  const mine = await call(alice.access_token, "create_song", song)
  const { song_id } = mine.structuredContent
  for (const token of [bob.access_token, null]) {
    for (const [name, args] of [
      ["get_song", { song_id }],
      ["edit_song", { song_id, edits: up }],
    ] as const) {
      expect((await call(token, name, args)).isError).toBe(true)
    }
  }

  // A song from before somebody connected becomes theirs with the next edit
  const shared = await call(null, "create_song", song)
  expect(shared.structuredContent.saved_in).toBe("temporary")
  const taken = await call(bob.access_token, "edit_song", {
    song_id: shared.structuredContent.song_id,
    edits: up,
  })
  expect(taken.structuredContent.saved_in).toBe("account")
  expect(taken.structuredContent.song_id).not.toBe(
    shared.structuredContent.song_id,
  )
  expect(await getNote(null, shared.structuredContent.song_id)).toBe(60)
})

test("the editor does not save over what the AI changed", async () => {
  const { access_token: token } = await connect("alice")
  const { structuredContent } = await call(token, "create_song", song)
  const { song_id, updated_at } = structuredContent
  const { structuredContent: edited } = await call(token, "edit_song", {
    song_id,
    edits: up,
  })
  const save = (ifUpdatedAt?: string) => {
    const body = new FormData()
    body.append("name", "From the editor")
    body.append("midi", new File([new Uint8Array([1])], "song.mid"))
    if (ifUpdatedAt !== undefined) {
      body.append("ifUpdatedAt", ifUpdatedAt)
    }
    return app.request(`/songs/${song_id}`, {
      method: "PUT",
      headers: as("alice"),
      body,
    })
  }
  expect((await save(updated_at)).status).toBe(409)
  const file = await app.request(`/songs/${song_id}/midi`, {
    headers: as("alice"),
  })
  expect(file.headers.get("Song-Updated-At")).toBe(edited.updated_at)
  const res = await save(edited.updated_at)
  expect(res.status).toBe(200)
  const saved = (await res.json()) as { updatedAt: string }
  expect((await save(saved.updatedAt)).status).toBe(200)
  // Editors from before do not send it
  expect((await save()).status).toBe(200)
})

test("deletes connections and tokens with the account", async () => {
  const { access_token: token } = await connect("alice")
  await call(token, "create_song", song)
  await app.request("/account", { method: "DELETE", headers: as("alice") })
  for (const name of COLLECTIONS) {
    expect((await db.collection(name).get()).size).toBe(0)
  }
  expect((await callMcp(token, "create_song", song)).status).toBe(401)
})

test("the songs in a conversation can not be played after the access ended", async () => {
  const song = { name: "Private", tracks: [{ notes: [[0, 480, 60, 100]] }] }
  const alice = await connect("alice")
  const bob = await connect("bob")
  const play = async (token: string) => {
    const result = await call(token, "create_song", song)
    const { pathname } = new URL(result.structuredContent.midi_url)
    return async () => (await app.request(pathname.replace("/api", ""))).status
  }
  const playOfAlice = await play(alice.access_token)
  const playOfBob = await play(bob.access_token)
  expect(await playOfAlice()).toBe(200)

  const [connection] = await listConnections("alice")
  const { status } = await app.request(`/connections/${connection?.id}`, {
    method: "DELETE",
    headers: as("alice"),
  })
  expect(status).toBe(204)
  expect(await playOfAlice()).toBe(404)
  expect(await playOfBob()).toBe(200)
})

const signInForReview = async (body: object) => {
  const res = await app.request("/review-sign-in", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

test("reviewers sign in to one account with the password", async () => {
  const password = "1234567890abcdef"
  const settings = db.doc("settings/review")
  const isOffered = async () => {
    const query = new URLSearchParams(accessRequest).toString()
    const res = await app.request(`/access-requests?${query}`)
    return ((await res.json()) as { hasReviewSignIn: boolean }).hasReviewSignIn
  }

  // Not before somebody set a password
  expect((await signInForReview({ password })).status).toBe(403)
  expect(await isOffered()).toBe(false)
  for (const passwordHash of ["", null, password]) {
    await settings.set({ passwordHash })
    expect((await signInForReview({ password: "" })).status).toBe(403)
    expect((await signInForReview({ password })).status).toBe(403)
  }

  const passwordHash = createHash("sha256").update(password).digest("hex")
  await settings.set({ passwordHash })
  expect(await isOffered()).toBe(true)
  expect(await signInForReview({ password, uid: "alice" })).toEqual({
    status: 201,
    body: { token: "sign-in-store-review" },
  })
  for (const wrong of [
    { password: `${password}0` },
    { password: passwordHash },
    { password: null },
    {},
  ]) {
    expect((await signInForReview(wrong)).status).toBe(403)
  }

  await settings.delete()
  expect((await signInForReview({ password })).status).toBe(403)
})
