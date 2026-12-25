/**
 * What apps load when they start. They do not wait for it and work without it,
 * so it only holds what can be missing. Released apps keep reading it: add to
 * it, but do not change or remove what is there.
 */
export const appConfig = {
  desktop: {
    /**
     * Older versions ask people who use the cloud to update. Raise it before
     * something is removed that they still use. Versions up to 0.5.0 do not
     * read it.
     */
    minimumVersion: "0.0.0",
  },
}
