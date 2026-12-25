import { Timestamp } from "firebase-admin/firestore"

/** Where the next page of a list ordered by a date starts */
export interface Cursor {
  date: Timestamp
  id: string
}

export const encodeCursor = ({ date, id }: Cursor) =>
  Buffer.from(JSON.stringify([date.seconds, date.nanoseconds, id])).toString(
    "base64url",
  )

export const decodeCursor = (value: string): Cursor | null => {
  try {
    const [seconds, nanoseconds, id] = JSON.parse(
      Buffer.from(value, "base64url").toString(),
    )
    if (typeof id !== "string" || id === "" || id.includes("/")) {
      return null
    }
    // Throws when the numbers are out of range
    return { date: new Timestamp(seconds, nanoseconds), id }
  } catch {
    return null
  }
}
