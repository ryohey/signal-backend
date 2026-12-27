import { z } from "zod"

/** An AI app that asks for access to the songs of a person */
export interface OAuthClient {
  /** The address of its Client ID Metadata Document */
  id: string
  name: string
  redirectUris: string[]
}

/** Where the apps are that can connect */
export const APP_ORIGINS = ["https://claude.ai", "https://chatgpt.com"]

const documentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(100),
  redirect_uris: z.array(z.string()).min(1).max(20),
})

const MAX_AGE_MS = 5 * 60 * 1000
const TIMEOUT_MS = 5000

const parseUrl = (url: string) => {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** Apps on the computer of the person listen on a port that is always new */
export const isLoopback = (url: URL) =>
  url.protocol === "http:" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)

// ChatGPT leaves this address out of its document in some cases, although it
// uses it with every server that sends `iss`
const EXTRA_REDIRECT_URIS = [
  "https://chatgpt.com/connector_platform_oauth_redirect",
]

/**
 * Whether the app may get its answer there. The document lists the addresses,
 * and they also have to belong to the app or to the computer of the person.
 */
export const isRedirectUriOf = (client: OAuthClient, redirectUri: string) => {
  const url = parseUrl(redirectUri)
  if (url === null || url.hash !== "" || url.username !== "") {
    return false
  }
  if (isLoopback(url)) {
    return client.redirectUris.some((registered) => {
      const other = parseUrl(registered)
      if (other === null || !isLoopback(other)) {
        return false
      }
      other.port = url.port
      return other.href === url.href
    })
  }
  return (
    url.origin === new URL(client.id).origin &&
    [...client.redirectUris, ...EXTRA_REDIRECT_URIS].includes(redirectUri)
  )
}

export type ClientLoader = (id: string) => Promise<OAuthClient | null>

/**
 * Apps are not registered here. Their ID is the address of a document about
 * them (Client ID Metadata Document). Only documents of the origins in the list
 * are loaded, so that nobody can make up an app that looks like Claude, and this
 * server does not request addresses that anyone chooses.
 */
export const createClientLoader = (
  origins: readonly string[],
  load: typeof fetch = fetch,
): ClientLoader => {
  const cache = new Map<string, { client: OAuthClient; expiresAt: number }>()

  return async (id) => {
    const url = parseUrl(id)
    if (
      url === null ||
      url.href !== id ||
      !origins.includes(url.origin) ||
      url.pathname === "/"
    ) {
      return null
    }
    const cached = cache.get(id)
    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return cached.client
    }
    try {
      const res = await load(id, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) {
        throw new Error(`It answered ${res.status}`)
      }
      const document = documentSchema.parse(await res.json())
      if (document.client_id !== id) {
        throw new Error("It is about another client")
      }
      const client = {
        id,
        name: document.client_name,
        redirectUris: document.redirect_uris,
      }
      // The IDs of ChatGPT differ for every connection
      if (cache.size >= 100) {
        cache.clear()
      }
      cache.set(id, { client, expiresAt: Date.now() + MAX_AGE_MS })
      return client
    } catch (e) {
      console.error(`Failed to load the client ${id}`, e)
      return null
    }
  }
}
