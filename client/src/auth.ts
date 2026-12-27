import { type FirebaseApp, initializeApp } from "firebase/app"
import {
  type Auth,
  AuthErrorCodes,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  type User as FirebaseUser,
  GithubAuthProvider,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  OAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithCustomToken,
  signInWithPopup,
  signOut,
  updateCurrentUser,
} from "firebase/auth"
import { SignInWindowError, withSignInWindow } from "./signInWindow"

export type SignInProvider = "google" | "github" | "apple"

/**
 * What a provider hands out after someone signed in, as JSON. With it another
 * app of the same person can sign in too.
 */
export interface Credential {
  providerId: string
  idToken?: string | undefined
  accessToken?: string | undefined
}

/** The account someone signed in with. The name others see is in the profile. */
export interface Account {
  id: string
  name: string | null
  photoURL: string | null
}

export type SignInErrorReason =
  /** The person closed the window */
  | "cancelled"
  /** The browser did not let the window open */
  | "popup-blocked"
  /** The email address is already used with another provider */
  | "other-provider"
  | "unknown"

export class SignInError extends Error {
  override readonly name = "SignInError"

  constructor(
    readonly reason: SignInErrorReason,
    options: ErrorOptions,
  ) {
    super(`Failed to sign in: ${reason}`, options)
  }
}

const createProvider = (provider: SignInProvider) => {
  switch (provider) {
    case "google":
      return new GoogleAuthProvider()
    case "github":
      return new GithubAuthProvider()
    case "apple":
      return new OAuthProvider("apple.com")
  }
}

const getReason = (error: unknown): SignInErrorReason => {
  if (error instanceof SignInWindowError) {
    return error.reason === "timeout" ? "unknown" : error.reason
  }
  switch ((error as { code?: unknown } | null)?.code) {
    case AuthErrorCodes.POPUP_CLOSED_BY_USER:
    case AuthErrorCodes.EXPIRED_POPUP_REQUEST:
    case AuthErrorCodes.USER_CANCELLED:
      return "cancelled"
    case AuthErrorCodes.POPUP_BLOCKED:
      return "popup-blocked"
    case AuthErrorCodes.NEED_CONFIRMATION:
      return "other-provider"
    default:
      return "unknown"
  }
}

const toAccount = (user: FirebaseUser): Account => ({
  id: user.uid,
  name: user.displayName,
  photoURL: user.photoURL,
})

export const createAuth = (app: FirebaseApp, emulatorURL: string | null) => {
  // Not getAuth, which loads more than is used here
  const auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  })
  if (emulatorURL !== null) {
    connectAuthEmulator(auth, emulatorURL)
  }

  // The window is empty until a script of Google has loaded, so the script loads
  // earlier. `auth` could load it, but then nobody is signed in until it has
  // loaded, and every call of the API waits. So the window belongs to an app of
  // its own.
  let windowAuth: Auth | null = null
  const getWindowAuth = () => {
    if (windowAuth === null) {
      windowAuth = initializeAuth(initializeApp(app.options, "sign-in"), {
        persistence: inMemoryPersistence,
        popupRedirectResolver: browserPopupRedirectResolver,
      })
      if (emulatorURL !== null) {
        connectAuthEmulator(windowAuth, emulatorURL)
      }
    }
    return windowAuth
  }

  /** The person closes it, or it closes itself after they signed in */
  const openWindow = async (provider: SignInProvider) => {
    try {
      return await withSignInWindow(() =>
        signInWithPopup(getWindowAuth(), createProvider(provider)),
      )
    } catch (cause) {
      throw new SignInError(getReason(cause), { cause })
    }
  }

  return {
    /**
     * Call it when the buttons to sign in appear, so that the window is not empty
     * for long. The buttons work before it resolves.
     */
    prepareSignIn: (): Promise<void> => getWindowAuth().authStateReady(),

    /** Has to be called right after a click, or the browser blocks the window */
    async signIn(provider: SignInProvider): Promise<Account> {
      const { user } = await openWindow(provider)
      try {
        await updateCurrentUser(auth, user)
      } catch (cause) {
        throw new SignInError("unknown", { cause })
      }
      return toAccount(user)
    },

    /**
     * Like signIn, but only returns the credential, for an app that can not open
     * the window itself. Nobody is signed in on this page.
     */
    async requestCredential(provider: SignInProvider): Promise<Credential> {
      const credential = OAuthProvider.credentialFromResult(
        await openWindow(provider),
      )
      if (credential === null) {
        throw new SignInError("unknown", {
          cause: new Error("There is no credential in the result"),
        })
      }
      const { providerId, idToken, accessToken } = credential
      return { providerId, idToken, accessToken }
    },

    /** Signs in with what requestCredential returned somewhere else */
    async signInWithCredential({
      providerId,
      idToken,
      accessToken,
    }: Credential): Promise<Account> {
      try {
        const { user } = await signInWithCredential(
          auth,
          new OAuthProvider(providerId).credential({
            ...(idToken !== undefined && { idToken }),
            ...(accessToken !== undefined && { accessToken }),
          }),
        )
        return toAccount(user)
      } catch (cause) {
        throw new SignInError(getReason(cause), { cause })
      }
    },

    /** Signs in with a token of the API, see /review-sign-in */
    async signInWithToken(token: string): Promise<Account> {
      try {
        return toAccount((await signInWithCustomToken(auth, token)).user)
      } catch (cause) {
        throw new SignInError(getReason(cause), { cause })
      }
    },

    signOut: () => signOut(auth),

    /** Also calls back once with the account that is signed in already */
    onAccountChanged: (
      callback: (account: Account | null) => void,
    ): (() => void) =>
      onAuthStateChanged(auth, (user) =>
        callback(user === null ? null : toAccount(user)),
      ),

    /** The account of the last visit is restored first */
    async getAccount(): Promise<Account | null> {
      await auth.authStateReady()
      return auth.currentUser === null ? null : toAccount(auth.currentUser)
    },

    async getIdToken(): Promise<string | null> {
      // The account of the last visit is restored first
      await auth.authStateReady()
      return (await auth.currentUser?.getIdToken()) ?? null
    },
  }
}
