import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import type { Catalog } from "../src/lib/i18n.ts";

/** Keep dynamic plugin names available on the first frame. Other English
 * fallbacks travel with their consumers, including direct route loads. */
export function messagesForSource(
  messages: Catalog["messages"],
  source: string,
) {
  const keys = new Set(
    [...source.matchAll(/["'`]([\w.-]+)["'`]/g)].map((match) => match[1]),
  );
  const prefixes = [...source.matchAll(/`([\w.-]+)\$\{/g)].map(
    (match) => match[1],
  );
  return Object.fromEntries(
    Object.entries(messages).filter(
      ([key]) =>
        keys.has(key) || prefixes.some((prefix) => key.startsWith(prefix)),
    ),
  );
}

export function routeEnglish(): Plugin {
  const catalog = resolve("src/locales/en.json");
  const registry = "virtual:spunto-english";
  let base: Catalog;
  let deferred: Catalog["messages"];
  return {
    name: "spunto-route-english",
    apply: "build",
    enforce: "pre",
    buildStart() {
      this.addWatchFile(catalog);
      const english: Catalog = JSON.parse(readFileSync(catalog, "utf8"));
      const messages: Catalog["messages"] = {};
      deferred = {};
      for (const [key, value] of Object.entries(english.messages)) {
        // Plugin metadata interpolates a whole key. Error paths must not
        // depend on a successfully downloaded optional route.
        const target = /^(plugin|errors|app|count)\./.test(key)
          ? messages
          : deferred;
        target[key] = value;
      }
      base = { ...english, messages };
    },
    resolveId(id) {
      if (id === registry) return "\0" + registry;
    },
    load(id) {
      if (id === "\0" + registry)
        return "export default " + JSON.stringify(base);
    },
    transform(source, id) {
      if (!id.startsWith(resolve("src") + "/") || !/\.tsx?$/.test(id)) return;
      if (id.endsWith("/src/lib/i18n.ts"))
        return source.replace('"../locales/en.json"', JSON.stringify(registry));
      const messages = messagesForSource(deferred, source);
      if (!Object.keys(messages).length) return;
      return `import __fallback from "${registry}";\nObject.assign(__fallback.messages,${JSON.stringify(messages)});\n${source}`;
    },
  };
}
