import { initializeApp } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"
import { getFirestore, Timestamp } from "firebase-admin/firestore"

// Fills the running emulators with accounts and songs to try things with. It
// can be repeated. The addresses are set here, so it can not reach production.
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099"

initializeApp({ projectId: "signal-9546d" })
const auth = getAuth()
const db = getFirestore()

const people = [
  { uid: "seed-alice", name: "Alice", bio: "Writes calm songs." },
  { uid: "seed-bob", name: "Bob", bio: "" },
]

const songs = [
  {
    name: "Morning scale",
    program: 0,
    notes: [60, 62, 64, 65, 67, 69, 71, 72],
    description: "For warming up. Play it slowly at first.",
    tags: ["piano", "practice"],
  },
  { name: "Slow strings", program: 48, notes: [57, 60, 64, 69] },
  {
    name: "朝の散歩",
    program: 73,
    notes: [67, 69, 71, 74, 71, 69, 67],
    tags: ["flute"],
  },
  { name: "Private draft", program: 4, notes: [60, 63, 67], isPublic: false },
]

const variableLength = (value: number): number[] =>
  value < 0x80
    ? [value]
    : [...variableLength(value >> 7).map((b) => b | 0x80), value & 0x7f]

/** A MIDI file with the notes one after another */
const createMidi = (program: number, notes: number[]) => {
  const track = [
    ...[0, 0xc0, program],
    ...notes.flatMap((note) => [
      ...[0, 0x90, note, 100],
      ...[...variableLength(480), 0x80, note, 0],
    ]),
    ...[0, 0xff, 0x2f, 0],
  ]
  const header = Buffer.from("MThd\0\0\0\x06\0\0\0\x01\x01\xe0MTrk", "latin1")
  const length = Buffer.alloc(4)
  length.writeUInt32BE(track.length)
  return Buffer.concat([header, length, Buffer.from(track)])
}

const now = Timestamp.now()

// Accounts can not be imported again
await auth.deleteUsers(people.map(({ uid }) => uid))

for (const { uid, name, bio } of people) {
  const email = `${name.toLowerCase()}@example.com`
  const { errors } = await auth.importUsers([
    {
      uid,
      email,
      emailVerified: true,
      displayName: name,
      // Shows the account in the sign-in window of the emulator
      providerData: [
        { uid, email, displayName: name, providerId: "google.com" },
      ],
    },
  ])
  if (errors[0] !== undefined) {
    throw errors[0].error
  }
  const user = { name, bio, createdAt: now, updatedAt: now }
  await db.doc(`users/${uid}`).set(user)

  for (const [i, song] of songs.entries()) {
    const id = `${uid}-${i}`
    const isPublic = song.isPublic ?? true
    const createdAt = Timestamp.fromMillis(now.toMillis() - i * 3600_000)
    const dataRef = db.doc(`songData/${id}`)
    await dataRef.set({
      userId: uid,
      isPublic,
      createdAt,
      updatedAt: createdAt,
      data: createMidi(song.program, song.notes),
    })
    await db.doc(`songs/${id}`).set({
      name: song.name,
      userId: uid,
      isPublic,
      createdAt,
      updatedAt: createdAt,
      dataRef,
      ...(song.description !== undefined && { description: song.description }),
      ...(song.tags !== undefined && { tags: song.tags }),
      ...(isPublic && { publishedAt: createdAt, playCount: i * 7, user }),
    })
  }
}

// Bob can hide songs and see reports
await db.doc("admins/seed-bob").set({})

console.log(
  `Added ${people.map((p) => p.name).join(" and ")}. Choose one of them in the sign-in window for Google.`,
)
