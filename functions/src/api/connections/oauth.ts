import { zValidator } from "@hono/zod-validator"
import type { Firestore } from "firebase-admin/firestore"
import { type Context, Hono } from "hono"
import { z } from "zod"
import { type ClientLoader, isLoopback, isRedirectUriOf } from "./clients.js"
import {
  createCode,
  exchangeCode,
  getUserIdOfToken,
  refreshTokens,
  type Tokens,
} from "./connections.js"

/** All that an app can ask for: to see, make and change the songs of a person */
export const SCOPE = "songs"

export interface OAuthUrls {
  /** Who issues the tokens. The addresses of this file are below it. */
  issuer: string
  /** The page of the editor where people allow the access */
  connect: string
}

/** What the tokens are for */
export const getResource = ({ issuer }: OAuthUrls) => `${issuer}/mcp`

const RESOURCE_METADATA = "/.well-known/oauth-protected-resource"

/** Tells an app how to get a token. For the header WWW-Authenticate. */
export const createChallenge = (
  { issuer }: OAuthUrls,
  error: "invalid_token",
  description: string,
) =>
  `Bearer resource_metadata="${issuer}${RESOURCE_METADATA}/mcp", scope="${SCOPE}", error="${error}", error_description="${description}"`

/** The person who allowed the access, "invalid", or null without a token */
export const authenticate = async (
  db: Firestore,
  header: string | undefined,
): Promise<{ userId: string } | "invalid" | null> => {
  const token = header?.match(/^Bearer +(\S+)$/i)?.[1]
  if (token === undefined) {
    return null
  }
  const userId = await getUserIdOfToken(db, token)
  return userId === null ? "invalid" : { userId }
}

/** What the app put into the address of the page `connect` */
export const accessRequestSchema = z.object({
  response_type: z.literal("code"),
  client_id: z.string().max(500),
  redirect_uri: z.string().max(2000),
  // The base64url of a SHA-256
  code_challenge: z.string().regex(/^[\w-]{43}$/),
  code_challenge_method: z.literal("S256"),
  resource: z.string().max(500),
  scope: z.string().max(500).optional(),
  state: z.string().max(5000).optional(),
})

type AccessRequest = z.output<typeof accessRequestSchema>

/** Null when it is no app that people can connect */
const checkRequest = async (
  urls: OAuthUrls,
  loadClient: ClientLoader,
  { client_id, redirect_uri, resource }: AccessRequest,
) => {
  if (resource !== getResource(urls)) {
    return null
  }
  const client = await loadClient(client_id)
  return client !== null && isRedirectUriOf(client, redirect_uri)
    ? client
    : null
}

/** Where the page sends the person after the decision */
const createAnswerUrl = (
  { issuer }: OAuthUrls,
  { redirect_uri, state }: AccessRequest,
  answer: { code: string } | { error: string },
) => {
  const url = new URL(redirect_uri)
  for (const [name, value] of Object.entries({
    ...answer,
    ...(state !== undefined && { state }),
    iss: issuer,
  })) {
    url.searchParams.set(name, value)
  }
  return url.href
}

/** For the page. Shows who asks, before anyone signs in. */
export const describeRequest = async (
  urls: OAuthUrls,
  loadClient: ClientLoader,
  request: AccessRequest,
) => {
  const client = await checkRequest(urls, loadClient, request)
  if (client === null) {
    return null
  }
  const redirect = new URL(request.redirect_uri)
  return {
    name: client.name,
    host: new URL(client.id).host,
    /** The app runs on this computer. Any program could claim to be it. */
    isLocal: isLoopback(redirect),
    redirectHost: redirect.host,
    cancelUrl: createAnswerUrl(urls, request, { error: "access_denied" }),
  }
}

/** For the page, after the person allowed the access */
export const allowRequest = async (
  db: Firestore,
  urls: OAuthUrls,
  loadClient: ClientLoader,
  userId: string,
  request: AccessRequest,
) => {
  const client = await checkRequest(urls, loadClient, request)
  if (client === null) {
    return null
  }
  const code = await createCode(db, userId, client, {
    redirectUri: request.redirect_uri,
    challenge: request.code_challenge,
  })
  return createAnswerUrl(urls, request, { code })
}

const tokenRequestSchema = z.discriminatedUnion("grant_type", [
  z.object({
    grant_type: z.literal("authorization_code"),
    client_id: z.string(),
    code: z.string(),
    redirect_uri: z.string(),
    code_verifier: z.string().min(43).max(128),
    resource: z.string().optional(),
  }),
  z.object({
    grant_type: z.literal("refresh_token"),
    client_id: z.string(),
    refresh_token: z.string(),
    resource: z.string().optional(),
  }),
])

type TokenRequest = z.output<typeof tokenRequestSchema>

const getTokens = (
  db: Firestore,
  request: TokenRequest,
): Promise<Tokens | null> => {
  switch (request.grant_type) {
    case "authorization_code":
      return exchangeCode(db, {
        code: request.code,
        clientId: request.client_id,
        redirectUri: request.redirect_uri,
        verifier: request.code_verifier,
      })
    case "refresh_token":
      return refreshTokens(db, {
        refreshToken: request.refresh_token,
        clientId: request.client_id,
      })
  }
}

const tokenForm = zValidator("form", tokenRequestSchema, (result, c) =>
  result.success
    ? undefined
    : tokenError(
        c,
        "invalid_request",
        // Never with the values, which are secrets
        z.prettifyError(result.error),
      ),
)

const tokenError = (c: Context, error: string, description: string) =>
  c.json({ error, error_description: description }, 400, {
    "Cache-Control": "no-store",
  })

/**
 * The routes that AI apps call themselves, as in OAuth 2.1 and the
 * specification of MCP. signalmidi.app forwards them, see vercel.json in the
 * signal repository.
 */
export const createOAuthRoutes = (db: Firestore, urls: OAuthUrls) => {
  const { issuer } = urls

  const resourceMetadata = {
    resource: getResource(urls),
    resource_name: "signal",
    authorization_servers: [issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
  }
  const serverMetadata = {
    issuer,
    authorization_endpoint: urls.connect,
    token_endpoint: `${issuer}/oauth/token`,
    // Some apps only ask for a refresh token when this is in the list. They get
    // one anyway.
    scopes_supported: [SCOPE, "offline_access"],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }

  return (
    new Hono()
      .get(RESOURCE_METADATA, (c) => c.json(resourceMetadata))
      .get(`${RESOURCE_METADATA}/mcp`, (c) => c.json(resourceMetadata))
      .get("/.well-known/oauth-authorization-server", (c) =>
        c.json(serverMetadata),
      )
      // Where apps look when the issuer has a path, as with the emulators
      .get("/.well-known/openid-configuration", (c) => c.json(serverMetadata))
      .post("/oauth/token", tokenForm, async (c) => {
        const request = c.req.valid("form")
        if (
          request.resource !== undefined &&
          request.resource !== getResource(urls)
        ) {
          return tokenError(c, "invalid_target", "This is not for signal")
        }
        const tokens = await getTokens(db, request)
        return tokens === null
          ? tokenError(
              c,
              "invalid_grant",
              "It is not valid anymore. The person has to connect again.",
            )
          : c.json(
              {
                access_token: tokens.accessToken,
                refresh_token: tokens.refreshToken,
                token_type: "Bearer",
                expires_in: tokens.expiresIn,
                scope: SCOPE,
              },
              200,
              { "Cache-Control": "no-store" },
            )
      })
  )
}
