import { legalText } from "./scripts/legal-text.ts";
import { localeMetadata } from "./scripts/locale-metadata.ts";
import { defineConfig } from "vitest/config";
export default defineConfig({
  plugins: [legalText(), localeMetadata()],
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    restoreMocks: true,
  },
});
