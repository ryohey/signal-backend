import { afterEach, expect, test, vi } from "vitest"
import {
  createClientLoader,
  isRedirectUriOf,
  type OAuthClient,
} from "./clients.js"

afterEach(() => vi.restoreAllMocks())

const ID = "https://claude.ai/oauth/mcp-oauth-client-metadata"
const document = {
  client_id: ID,
  client_name: "Claude",
  redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
}

const createLoad = (body: object, status = 200) =>
  vi.fn<typeof fetch>(async () => Response.json(body, { status }))

test("loads the document of an app, and keeps it for a while", async () => {
  const load = createLoad(document)
  const loadClient = createClientLoader(["https://claude.ai"], load)
  const client = {
    id: ID,
    name: "Claude",
    redirectUris: document.redirect_uris,
  }
  expect(await loadClient(ID)).toEqual(client)
  expect(await loadClient(ID)).toEqual(client)
  expect(load).toHaveBeenCalledTimes(1)
})

test.each([
  "https://claude.ai.evil.test/oauth/client.json",
  "https://evil.test/claude.ai",
  "https://claude.ai@evil.test/client.json",
  "http://claude.ai/oauth/client.json",
  "https://claude.ai/",
  "https://claude.ai/a/../b",
  "http://169.254.169.254/latest",
  "claude",
])("does not load %s", async (id) => {
  const load = createLoad({ ...document, client_id: id })
  expect(await createClientLoader(["https://claude.ai"], load)(id)).toBeNull()
  expect(load).not.toHaveBeenCalled()
})

test("refuses a document about another app, and a broken one", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  for (const load of [
    createLoad({ ...document, client_id: `${ID}2` }),
    createLoad({ client_id: ID }),
    createLoad(document, 404),
  ]) {
    expect(await createClientLoader(["https://claude.ai"], load)(ID)).toBeNull()
  }
})

const claude: OAuthClient = {
  id: ID,
  name: "Claude",
  redirectUris: [
    "https://claude.ai/api/mcp/auth_callback",
    "https://elsewhere.test/callback",
    "http://localhost/callback",
  ],
}

test.each([
  ["https://claude.ai/api/mcp/auth_callback", true],
  ["http://localhost:3118/callback", true],
  ["https://claude.ai/api/mcp/auth_callback?x=1", false],
  ["https://claude.ai/other", false],
  // In the document, but not of the app
  ["https://elsewhere.test/callback", false],
  ["http://localhost:3118/other", false],
  ["http://127.0.0.1:3118/callback", false],
  ["http://localhost.evil.test/callback", false],
  ["https://chatgpt.com/connector_platform_oauth_redirect", false],
  ["javascript:alert(1)", false],
  ["nonsense", false],
])("whether %s belongs to the app: %s", (uri, expected) => {
  expect(isRedirectUriOf(claude, uri)).toBe(expected)
})

test("knows the address that ChatGPT leaves out", () => {
  const chatGpt = {
    id: "https://chatgpt.com/oauth/abc/client.json",
    name: "ChatGPT",
    redirectUris: ["https://chatgpt.com/connector/oauth/abc"],
  }
  const uri = "https://chatgpt.com/connector_platform_oauth_redirect"
  expect(isRedirectUriOf(chatGpt, uri)).toBe(true)
})
