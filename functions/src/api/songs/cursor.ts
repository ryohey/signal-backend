import { Timestamp } from "firebase-admin/firestore"

/** Where the next page of a list ordered by publishedAt starts */
export interface Cursor {
  publishedAt: Timestamp
  id: string
}

export const encodeCursor = ({ publishedAt, id }: Cursor) =>
  Buffer.from(
    JSON.stringify([publishedAt.seconds, publishedAt.nanoseconds, id]),
  ).toString("base64url")

export const decodeCursor = (value: string): Cursor | null => {
  try {
    const [seconds, nanoseconds, id] = JSON.parse(
      Buffer.from(value, "base64url").toString(),
    )
    if (typeof id !== "string" || id === "" || id.includes("/")) {
      return null
    }
    // Throws when the numbers are out of range
    return { publishedAt: new Timestamp(seconds, nanoseconds), id }
  } catch {
    return null
  }
}
