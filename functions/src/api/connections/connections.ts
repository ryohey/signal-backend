import { createHash, randomBytes } from "node:crypto"
import {
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  Timestamp,
  type Transaction,
} from "firebase-admin/firestore"
import { z } from "zod"
import type { OAuthClient } from "./clients.js"

// A connection lets an AI app work with the songs of a person. The app shows it
// with an access token, and gets a new one with a refresh token. Tokens are
// random, and stored as hashes only, so that nobody can use what is stored.
//
// connections/<hash of user and client>: one for each person and app
// oauthTokens/<hash of the token>: codes, access tokens and refresh tokens
//
// firestore.rules keep both from clients. TTL policies delete them once they
// have expired.

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const CODE_AGE = 2 * MINUTE
const ACCESS_TOKEN_AGE = 60 * MINUTE
/** An app that is not used for that long has to ask again */
const REFRESH_TOKEN_AGE = 180 * DAY
/**
 * An app that did not receive the answer, or that asks twice at once, may use
 * its old refresh token again for this long
 */
const REUSE_AGE = MINUTE

export interface Connection {
  id: string
  /** The name that the app gives itself */
  name: string
  /** The host that the app belongs to */
  host: string
  createdAt: string
  lastUsedAt: string
}

export interface Tokens {
  accessToken: string
  refreshToken: string
  /** Seconds until the access token expires */
  expiresIn: number
}

const timestamp = z.instanceof(Timestamp)

const tokenSchema = z.object({
  type: z.enum(["code", "access", "refresh"]),
  userId: z.string().min(1),
  clientId: z.string(),
  expiresAt: timestamp,
  usedAt: timestamp.nullish(),
  // Only of codes
  clientName: z.string().nullish(),
  redirectUri: z.string().nullish(),
  challenge: z.string().nullish(),
})

type Token = z.output<typeof tokenSchema>

const connectionSchema = z.object({
  clientId: z.string(),
  name: z.string(),
  createdAt: timestamp,
  lastUsedAt: timestamp,
})

const hash = (text: string, encoding: "hex" | "base64url" = "hex") =>
  createHash("sha256").update(text).digest(encoding)

const connectionsOf = (db: Firestore) => db.collection("connections")
const tokensOf = (db: Firestore) => db.collection("oauthTokens")

const getConnectionRef = (db: Firestore, userId: string, clientId: string) =>
  connectionsOf(db).doc(hash(`${userId} ${clientId}`))

/** Returns null for a token that does not exist or has expired */
const parseToken = (doc: DocumentSnapshot, type: Token["type"]) => {
  const { success, data } = tokenSchema.safeParse(doc.data())
  return success && data.type === type && data.expiresAt.toMillis() > Date.now()
    ? data
    : null
}

const createToken = () => randomBytes(32).toString("base64url")

const after = (age: number) => Timestamp.fromMillis(Date.now() + age)

/** For the app, after the person allowed the access. It is valid only once. */
export const createCode = async (
  db: Firestore,
  userId: string,
  client: OAuthClient,
  request: { redirectUri: string; challenge: string },
): Promise<string> => {
  const code = createToken()
  await tokensOf(db)
    .doc(hash(code))
    .create({
      type: "code",
      userId,
      clientId: client.id,
      clientName: client.name,
      ...request,
      expiresAt: after(CODE_AGE),
    })
  return code
}

const issueTokens = (
  db: Firestore,
  transaction: Transaction,
  connection: DocumentReference,
  { userId, clientId }: Token,
): Tokens => {
  const accessToken = createToken()
  const refreshToken = createToken()
  const common = { userId, clientId }
  transaction.create(tokensOf(db).doc(hash(accessToken)), {
    ...common,
    type: "access",
    expiresAt: after(ACCESS_TOKEN_AGE),
  })
  transaction.create(tokensOf(db).doc(hash(refreshToken)), {
    ...common,
    type: "refresh",
    expiresAt: after(REFRESH_TOKEN_AGE),
  })
  transaction.set(
    connection,
    { lastUsedAt: Timestamp.now(), expiresAt: after(REFRESH_TOKEN_AGE) },
    { merge: true },
  )
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_AGE / 1000 }
}

/** What was used twice may be stolen, so the connection ends for everyone */
const endIfStolen = async (
  db: Firestore,
  result: Tokens | null | { stolen: Token },
) => {
  if (result !== null && "stolen" in result) {
    const { userId, clientId } = result.stolen
    console.warn(`A token of ${clientId} was used again`)
    await endConnection(db, getConnectionRef(db, userId, clientId).id, userId)
    return null
  }
  return result
}

/** Returns null when the code is not valid */
export const exchangeCode = async (
  db: Firestore,
  request: {
    code: string
    clientId: string
    redirectUri: string
    verifier: string
  },
): Promise<Tokens | null> => {
  const ref = tokensOf(db).doc(hash(request.code))
  const result = await db.runTransaction(async (transaction) => {
    const code = parseToken(await transaction.get(ref), "code")
    if (
      code === null ||
      code.clientId !== request.clientId ||
      code.redirectUri !== request.redirectUri ||
      code.challenge !== hash(request.verifier, "base64url")
    ) {
      return null
    }
    if (code.usedAt != null) {
      return { stolen: code }
    }
    const connection = getConnectionRef(db, code.userId, code.clientId)
    const isNew = !(await transaction.get(connection)).exists
    transaction.update(ref, { usedAt: Timestamp.now() })
    transaction.set(
      connection,
      {
        userId: code.userId,
        clientId: code.clientId,
        name: code.clientName,
        ...(isNew && { createdAt: Timestamp.now() }),
      },
      { merge: true },
    )
    return issueTokens(db, transaction, connection, code)
  })
  return endIfStolen(db, result)
}

/** Returns null when the token is not valid, or the person ended the access */
export const refreshTokens = async (
  db: Firestore,
  request: { refreshToken: string; clientId: string },
): Promise<Tokens | null> => {
  const ref = tokensOf(db).doc(hash(request.refreshToken))
  const result = await db.runTransaction(async (transaction) => {
    const token = parseToken(await transaction.get(ref), "refresh")
    if (token === null || token.clientId !== request.clientId) {
      return null
    }
    const connection = getConnectionRef(db, token.userId, token.clientId)
    if (!(await transaction.get(connection)).exists) {
      return null
    }
    if (token.usedAt == null) {
      transaction.update(ref, { usedAt: Timestamp.now() })
    } else if (token.usedAt.toMillis() < Date.now() - REUSE_AGE) {
      return { stolen: token }
    }
    return issueTokens(db, transaction, connection, token)
  })
  return endIfStolen(db, result)
}

/** The app that a person connected */
export interface ConnectedApp {
  userId: string
  clientId: string
}

/** Who shows an access token, or null when it is not valid */
export const getAppOfToken = async (
  db: Firestore,
  accessToken: string,
): Promise<ConnectedApp | null> => {
  const ref = tokensOf(db).doc(hash(accessToken))
  const token = parseToken(await ref.get(), "access")
  return token && { userId: token.userId, clientId: token.clientId }
}

export const listConnections = async (
  db: Firestore,
  userId: string,
): Promise<Connection[]> => {
  const { docs } = await connectionsOf(db).where("userId", "==", userId).get()
  return docs
    .flatMap((doc) => {
      const { success, data } = connectionSchema.safeParse(doc.data())
      return success
        ? [
            {
              id: doc.id,
              name: data.name,
              host: new URL(data.clientId).host,
              createdAt: data.createdAt.toDate().toISOString(),
              lastUsedAt: data.lastUsedAt.toDate().toISOString(),
            },
          ]
        : []
    })
    .sort((a, b) => (a.lastUsedAt < b.lastUsedAt ? 1 : -1))
}

/** Returns false when there is no such connection of this person */
export const endConnection = async (
  db: Firestore,
  id: string,
  userId: string,
): Promise<boolean> => {
  const ref = connectionsOf(db).doc(id)
  const doc = await ref.get()
  if (doc.get("userId") !== userId) {
    return false
  }
  // First, because no new tokens are made without it
  await ref.delete()
  const snapshots = await Promise.all(
    // With the previews, the songs in old conversations can not be played
    // anymore
    [tokensOf(db), db.collection("previews")].map((collection) =>
      collection
        .where("userId", "==", userId)
        .where("clientId", "==", doc.get("clientId"))
        .select()
        .get(),
    ),
  )
  const docs = snapshots.flatMap(({ docs }) => docs)
  const writer = db.bulkWriter()
  const deletions = Promise.all(docs.map(({ ref }) => writer.delete(ref)))
  await Promise.all([deletions, writer.close()])
  return true
}
