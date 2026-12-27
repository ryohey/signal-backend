import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { withSignInWindow } from "../client/src/signInWindow.ts"

const HANDLER = "https://signal.firebaseapp.com/__/auth/handler?providerId=x"

const createWindow = () => {
  const signInWindow = {
    closed: false,
    close: vi.fn(() => {
      signInWindow.closed = true
    }),
    location: { replace: vi.fn() },
    document: { title: "", body: { textContent: "" } },
  }
  return signInWindow
}

describe("withSignInWindow", () => {
  const open = vi.fn<(url?: string) => ReturnType<typeof createWindow> | null>()
  let page: {
    open: typeof open
    location: { href: string }
    screen: { availWidth: number; availHeight: number }
  }

  /** Opens the window after a while, like Firebase, and ends when told to */
  const createSignIn = () => {
    let load = () => {}
    let finish: (value: string) => void = () => {}
    let opened: ReturnType<typeof createWindow> | null = null
    const signIn = async () => {
      await new Promise<void>((resolve) => {
        load = resolve
      })
      opened = page.open(HANDLER)
      if (opened === null) {
        throw new Error("auth/popup-blocked")
      }
      return await new Promise<string>((resolve) => {
        finish = resolve
      })
    }
    return {
      signIn,
      load: async () => {
        load()
        await vi.advanceTimersByTimeAsync(0)
        return opened
      },
      finish: (value: string) => finish(value),
    }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    open.mockReset()
    page = {
      open,
      location: { href: "https://signalmidi.app/edit" },
      screen: { availWidth: 1000, availHeight: 800 },
    }
    vi.stubGlobal("window", page)
    vi.stubGlobal("navigator", {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("opens a window at once and gives it to Firebase later", async () => {
    const signInWindow = createWindow()
    open.mockReturnValue(signInWindow)
    const { signIn, load, finish } = createSignIn()

    const result = withSignInWindow(signIn)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0]?.[0]).toBe("")

    await vi.advanceTimersByTimeAsync(10_000)
    expect(await load()).toBe(signInWindow)
    expect(open).toHaveBeenCalledTimes(1)
    expect(signInWindow.location.replace).toHaveBeenCalledWith(HANDLER)

    // It takes as long as the person needs
    await vi.advanceTimersByTimeAsync(300_000)
    finish("account")
    expect(await result).toBe("account")
    expect(page.open).toBe(open)
  })

  it("leaves other windows alone", async () => {
    open.mockImplementation(createWindow)
    const { signIn, load, finish } = createSignIn()
    const result = withSignInWindow(signIn)
    page.open("https://signalmidi.app/home")
    expect(open).toHaveBeenLastCalledWith("https://signalmidi.app/home")
    await load()
    finish("account")
    await result
  })

  it("reports that the browser blocked the window", async () => {
    open.mockReturnValue(null)
    const signIn = vi.fn()
    await expect(withSignInWindow(signIn)).rejects.toMatchObject({
      reason: "popup-blocked",
    })
    expect(signIn).not.toHaveBeenCalled()
    expect(page.open).toBe(open)
  })

  it("stops when the person closes the empty window", async () => {
    const signInWindow = createWindow()
    open.mockReturnValue(signInWindow)
    const { signIn, load } = createSignIn()
    const result = expect(withSignInWindow(signIn)).rejects.toMatchObject({
      reason: "cancelled",
    })
    signInWindow.closed = true
    await vi.advanceTimersByTimeAsync(1000)
    await result

    // Firebase is ready too late, and must not open another window
    expect(await load()).toBeNull()
    expect(open).toHaveBeenCalledTimes(1)
    expect(page.open).toBe(open)
  })

  it("closes the window when Google does not answer", async () => {
    const signInWindow = createWindow()
    open.mockReturnValue(signInWindow)
    const { signIn, load } = createSignIn()
    const result = expect(withSignInWindow(signIn)).rejects.toMatchObject({
      reason: "timeout",
    })
    await vi.advanceTimersByTimeAsync(31_000)
    await result
    expect(signInWindow.close).toHaveBeenCalled()
    expect(await load()).toBeNull()
  })

  it("closes the window when Firebase fails before it needs it", async () => {
    const signInWindow = createWindow()
    open.mockReturnValue(signInWindow)
    await expect(
      withSignInWindow(() => Promise.reject(new Error("offline"))),
    ).rejects.toThrow("offline")
    expect(signInWindow.close).toHaveBeenCalled()
    expect(page.open).toBe(open)
  })

  it("only keeps the window of the last click", async () => {
    const windows = [createWindow(), createWindow()] as const
    open.mockReturnValueOnce(windows[0]).mockReturnValueOnce(windows[1])
    const first = expect(
      withSignInWindow(async () => {
        await vi.advanceTimersByTimeAsync(100)
        throw new Error("auth/cancelled-popup-request")
      }),
    ).rejects.toThrow("auth/cancelled-popup-request")
    const { signIn, load, finish } = createSignIn()
    const second = withSignInWindow(signIn)
    expect(windows[0].closed).toBe(true)
    await first
    expect(await load()).toBe(windows[1])
    finish("account")
    expect(await second).toBe("account")
    expect(page.open).toBe(open)
  })

  it("lets Firebase open a link in an app on the home screen", async () => {
    vi.stubGlobal("navigator", { standalone: true })
    expect(await withSignInWindow(async () => "account")).toBe("account")
    expect(open).not.toHaveBeenCalled()
  })
})
