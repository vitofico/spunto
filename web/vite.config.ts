import { legalText } from "./scripts/legal-text.ts";
import { routeEnglish } from "./scripts/route-english.ts";
import { localeMetadata } from "./scripts/locale-metadata.ts";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [legalText(), localeMetadata(), routeEnglish(), react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: Object.fromEntries(
      ["/api", "^/a(?:/|[?]|$)", "/mcp"].map((path) => [
        path,
        { target: "http://127.0.0.1:8080", changeOrigin: false },
      ]),
    ),
  },
  build: {
    manifest: true,
    license: { fileName: "third-party-notices.txt" },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "core",
              test: /[\\/]src[\\/](?:lib[\\/](?:api|drafts|editor|query|i18n|identity|platform|text)\.ts$|App\.tsx$|main\.tsx$|locales[\\/]en\.json$|pages[\\/]Timeline\.tsx$|components[\\/]core[\\/](?:NoteCard|Editor|Icon|Menu|Toast|ConfirmDialog)\.tsx$|features[\\/]TimelineSlots\.tsx$)/,
            },
          ],
        },
      },
    },
  },
});
