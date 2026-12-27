import { Timestamp } from "firebase-admin/firestore"

/** Where the next page of a list starts */
export interface Cursor {
  /** The date or the number that the list is ordered by */
  value: Timestamp | number
  id: string
}

export const encodeCursor = ({ value, id }: Cursor) =>
  Buffer.from(
    JSON.stringify(
      typeof value === "number"
        ? [value, id]
        : [value.seconds, value.nanoseconds, id],
    ),
  ).toString("base64url")

export const decodeCursor = (text: string): Cursor | null => {
  try {
    const values = JSON.parse(Buffer.from(text, "base64url").toString())
    const id = values.pop()
    if (typeof id !== "string" || id === "" || id.includes("/")) {
      return null
    }
    if (values.length === 1) {
      return typeof values[0] === "number" ? { value: values[0], id } : null
    }
    // Throws when the numbers are out of range
    return { value: new Timestamp(values[0], values[1]), id }
  } catch {
    return null
  }
}
