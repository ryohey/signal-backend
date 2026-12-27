import type { FirebaseApp } from "firebase/app"
import type { Firestore } from "firebase/firestore"

export const createSongWatcher = (
  app: FirebaseApp,
  emulatorHost: string | undefined,
) => {
  const load = async () => {
    // Large, and only needed while somebody has a song of their own open
    const { connectFirestoreEmulator, doc, getFirestore, onSnapshot } =
      await import("firebase/firestore")
    const db: Firestore = getFirestore(app)
    if (emulatorHost !== undefined) {
      connectFirestoreEmulator(db, emulatorHost, 8080)
    }
    return { db, doc, onSnapshot }
  }
  let firestore: ReturnType<typeof load> | null = null

  /**
   * Calls back with `updatedAt` of a song whenever somebody saved it, also on
   * another device or from an AI app, and once at the start. Only works for the
   * songs of the person who is signed in. Returns a function that stops it.
   */
  return (
    id: string,
    onSaved: (updatedAt: string) => void,
    onError: (error: unknown) => void,
  ): (() => void) => {
    let stop: (() => void) | null = null
    let isStopped = false
    firestore ??= load()
    firestore
      .then(({ db, doc, onSnapshot }) => {
        if (isStopped) {
          return
        }
        stop = onSnapshot(
          doc(db, "songs", id),
          (snapshot) => {
            const updatedAt: unknown = snapshot.get("updatedAt")
            if (
              typeof updatedAt === "object" &&
              updatedAt !== null &&
              "toDate" in updatedAt &&
              typeof updatedAt.toDate === "function"
            ) {
              onSaved(updatedAt.toDate().toISOString())
            }
          },
          onError,
        )
      })
      .catch((e) => {
        // Try again with the next song
        firestore = null
        onError(e)
      })
    return () => {
      isStopped = true
      stop?.()
    }
  }
}
