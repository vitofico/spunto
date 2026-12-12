import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

/** Bundle the same documents as the source distribution without exposing
 * files outside the web root on a development server. */
export function legalText(): Plugin {
  const name = "virtual:spunto-legal";
  return {
    name: "spunto-legal",
    resolveId(id) {
      if (id === name) return "\0" + id;
    },
    load(id) {
      if (id !== "\0" + name) return;
      const read = (filename: string) => {
        const file = resolve("..", filename);
        this.addWatchFile(file);
        return JSON.stringify(readFileSync(file, "utf8"));
      };
      return `export const license=${read("LICENSE")},privacy=${read("PRIVACY.md")};`;
    },
  };
}
