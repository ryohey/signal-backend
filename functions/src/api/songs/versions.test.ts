import { expect, it } from "vitest"
import { compactAutosaves } from "./versions.js"

const now = Date.UTC(2026, 11, 27, 12, 30)
const at = (minutes: number) => ({
  createdAt: new Date(now - minutes * 60000).toISOString(),
})
const recent = Array.from({ length: 15 }, (_, i) => at(i))

it("compacts only at capacity and keeps the newest snapshot of each older hour and day", () => {
  const versions = [
    ...recent,
    ...[
      16, 17, 60, 61, 120, 180, 240, 300, 360, 420, 480, 1440, 1500, 2880,
      10080,
    ].map(at),
  ]
  expect(compactAutosaves(versions.slice(0, 29))).toEqual([])
  expect(compactAutosaves(versions)).toEqual([10080, 1500, 61, 17].map(at))
})

it("reserves daily history even when many distinct hours fill the limit", () => {
  const hours = Array.from({ length: 15 }, (_, i) => at((i + 1) * 60))
  expect(compactAutosaves([...recent, ...hours, at(2880)])).toEqual([at(900)])
})

it("bounds large deletes and always keeps the latest edits", () => {
  const versions = Array.from({ length: 31 }, (_, i) => at(i))
  expect(compactAutosaves(versions)).toEqual([30, 29, 28, 27, 26, 25].map(at))
})
