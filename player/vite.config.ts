import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import { viteSingleFile } from "vite-plugin-singlefile"

// Hosts show the page from its text alone, so everything has to be in one file.
// The function `api` reads it from there.
export default defineConfig({
  plugins: [viteSingleFile()],
  resolve: {
    alias: {
      "stb-vorbis": fileURLToPath(new URL("src/noVorbis.ts", import.meta.url)),
    },
  },
  build: {
    target: "es2022",
    outDir: "../functions/assets",
    emptyOutDir: true,
    rolldownOptions: { input: "player.html" },
  },
})
