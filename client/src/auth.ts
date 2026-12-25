import type { FirebaseApp } from "firebase/app"
import {
  AuthErrorCodes,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  type User as FirebaseUser,
  GithubAuthProvider,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  OAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "firebase/auth"

export type SignInProvider = "google" | "github" | "apple"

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

  return {
    /** Has to be called right after a click, or the browser blocks the window */
    async signIn(provider: SignInProvider): Promise<Account> {
      try {
        const { user } = await signInWithPopup(
          auth,
          createProvider(provider),
          browserPopupRedirectResolver,
        )
        return toAccount(user)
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

    async getIdToken(): Promise<string | null> {
      // The account of the last visit is restored first
      await auth.authStateReady()
      return (await auth.currentUser?.getIdToken()) ?? null
    },
  }
}
