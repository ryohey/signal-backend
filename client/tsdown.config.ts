import { defineConfig } from "tsdown"

// Hono is bundled together with its types, because the types of the routes
// break when an app uses another version of it
export default defineConfig({
  entry: "src/index.ts",
  platform: "browser",
  dts: true,
  // Only seen on the way to the types of the routes, and not in the result
  deps: {
    neverBundle: [/^firebase-admin/, /^@google-cloud/],
    onlyBundle: ["hono"],
  },
})
