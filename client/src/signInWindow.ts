// Firebase opens this page of its own in the window
const HANDLER_PATH = /\/auth\/handler$/
const SIZE = { width: 500, height: 600 }
const CLOSED_CHECK_INTERVAL = 500
const LOAD_TIMEOUT = 30_000

export type SignInWindowErrorReason = "cancelled" | "popup-blocked" | "timeout"

export class SignInWindowError extends Error {
  override readonly name = "SignInWindowError"

  readonly reason: SignInWindowErrorReason

  constructor(reason: SignInWindowErrorReason) {
    super(`The window to sign in is not available: ${reason}`)
    this.reason = reason
  }
}

// The window that waits for its address. null after it has got it, and when the
// person closed it in the meantime.
let waitingWindow: Window | null = null
let attempts = 0
let browserOpen: typeof window.open | null = null

const isHandler = (url: string | URL | undefined) =>
  url !== undefined &&
  HANDLER_PATH.test(new URL(url, window.location.href).pathname)

const interceptOpen = () => {
  attempts++
  if (browserOpen !== null) {
    return
  }
  const open = window.open
  browserOpen = open
  window.open = (url, ...rest) => {
    if (!isHandler(url)) {
      return open.call(window, url, ...rest)
    }
    const signInWindow = waitingWindow
    waitingWindow = null
    // Without a window Firebase reports that the browser blocked it
    signInWindow?.location.replace(String(url))
    return signInWindow
  }
}

const restoreOpen = () => {
  attempts--
  if (attempts === 0 && browserOpen !== null) {
    window.open = browserOpen
    browserOpen = null
  }
}

const openEmptyWindow = () => {
  const { width, height } = SIZE
  const left = Math.max((window.screen.availWidth - width) / 2, 0)
  const top = Math.max((window.screen.availHeight - height) / 2, 0)
  const signInWindow = window.open(
    "",
    "_blank",
    `width=${width},height=${height},left=${left},top=${top}`,
  )
  if (signInWindow !== null) {
    signInWindow.document.title = "Loading..."
    signInWindow.document.body.textContent = "Loading..."
  }
  return signInWindow
}

/**
 * Runs `signIn`, in which Firebase opens a window, but opens that window before.
 *
 * Firebase first loads a script and a hidden page of Google, which takes long on
 * a phone. Safari only lets a window open within a second after a click, and
 * without a window nothing seems to happen.
 */
export const withSignInWindow = async <T>(
  signIn: () => Promise<T>,
): Promise<T> => {
  // An app on the home screen of an iPhone. Firebase opens a link there instead.
  if ("standalone" in navigator && navigator.standalone === true) {
    return signIn()
  }

  waitingWindow?.close()
  const signInWindow = openEmptyWindow()
  waitingWindow = signInWindow
  if (signInWindow === null) {
    throw new SignInWindowError("popup-blocked")
  }

  interceptOpen()
  const result = signIn().finally(restoreOpen)

  let interval: ReturnType<typeof setInterval> | undefined
  const startTime = Date.now()
  const isGivenUp = new Promise<never>((_, reject) => {
    interval = setInterval(() => {
      if (waitingWindow !== signInWindow) {
        // Firebase has it now, and notices itself when it is closed
        clearInterval(interval)
      } else if (signInWindow.closed) {
        reject(new SignInWindowError("cancelled"))
      } else if (Date.now() - startTime > LOAD_TIMEOUT) {
        reject(new SignInWindowError("timeout"))
      }
    }, CLOSED_CHECK_INTERVAL)
  })

  try {
    return await Promise.race([result, isGivenUp])
  } finally {
    clearInterval(interval)
    if (waitingWindow === signInWindow) {
      waitingWindow = null
      signInWindow.close()
    }
  }
}
