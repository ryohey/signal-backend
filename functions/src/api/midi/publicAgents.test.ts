import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import axios from "axios"
import { afterAll, beforeAll, expect, test } from "vitest"
import { createRestrictedAgents, isPublicAddress } from "./publicAgents.js"

const server = createServer((req, res) => {
  if (req.url === "/redirect") {
    res.writeHead(302, { Location: "http://169.254.169.254/" }).end()
  } else {
    res.end("ok")
  }
})
let port = 0

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(() => {
  server.close()
})

const get = (url: string, isAllowed: (address: string) => boolean) =>
  axios.get(url, {
    ...createRestrictedAgents(isAllowed),
    proxy: false,
    timeout: 5000,
  })

test.each([
  "127.0.0.1",
  "0.0.0.0",
  "10.0.0.1",
  "172.16.0.1",
  "192.168.0.1",
  "100.64.0.1",
  "169.254.169.254",
  "::1",
  "::",
  "fe80::1",
  "fd00::1",
  "::ffff:127.0.0.1",
  "64:ff9b::a9fe:a9fe",
])("%s is not public", (address) => {
  expect(isPublicAddress(address)).toBe(false)
})

test.each(["8.8.8.8", "2606:4700:4700::1111"])("%s is public", (address) => {
  expect(isPublicAddress(address)).toBe(true)
})

test("connects to allowed addresses, also by name", async () => {
  for (const host of ["127.0.0.1", "localhost"]) {
    expect((await get(`http://${host}:${port}/`, () => true)).data).toBe("ok")
  }
})

test.each([
  "127.0.0.1",
  "localhost",
  // other ways to write 127.0.0.1
  "2130706433",
  "0x7f.1",
  "[::ffff:127.0.0.1]",
])("does not connect to %s", async (host) => {
  await expect(get(`http://${host}:${port}/`, isPublicAddress)).rejects.toThrow(
    "not allowed",
  )
  await expect(
    get(`https://${host}:${port}/`, isPublicAddress),
  ).rejects.toThrow("not allowed")
})

test("does not follow a redirect to an address that is not allowed", async () => {
  await expect(
    get(
      `http://127.0.0.1:${port}/redirect`,
      (address) => address === "127.0.0.1",
    ),
  ).rejects.toThrow("169.254.169.254")
})
