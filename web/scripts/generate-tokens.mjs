import { readFileSync, writeFileSync } from "node:fs";
import { themeIssues } from "./theme-contrast.mjs";
const tokens = JSON.parse(readFileSync("tokens.json", "utf8"));
const catalog = Object.entries(tokens.catalog);
if (
    JSON.stringify(Object.keys(tokens.catalog)) !==
    JSON.stringify(Object.keys(tokens.themes))
)
    throw new Error("Theme catalog and palette IDs must match in order.");
if (!catalog.length || catalog[0][1].retired)
    throw new Error(
        "The first catalog theme is the default and must be offered.",
    );
for (const [id, modes] of Object.entries(tokens.themes)) {
    const issues = themeIssues(modes);
    if (issues.length) throw new Error(`${id}: ${issues.join("; ")}`);
}
writeFileSync(
    "../server/src/spunto/host/theme_tokens.json",
    JSON.stringify(tokens.themes, null, 2) + "\n",
);
writeFileSync(
    "../server/src/spunto/host/theme_catalog.json",
    JSON.stringify(tokens.catalog, null, 2) + "\n",
);
writeFileSync(
    "src/lib/theme-catalog.ts",
    "// Generated from web/tokens.json; run pnpm generate:tokens.\n" +
        `export const themeCatalog = ${JSON.stringify(
            catalog.map(([id, { name, retired }]) => ({
                id,
                name,
                retired: !!retired,
            })),
            null,
            2,
        )} as const;\n` +
        "export const defaultTheme = themeCatalog[0];\n" +
        'export type BuiltinTheme = (typeof themeCatalog)[number]["id"];\n' +
        "export type Theme = string;\n",
);
const rules = Object.entries(tokens.themes).flatMap(([theme, modes]) =>
    Object.entries(modes).map(
        ([mode, values]) =>
            `:root[data-theme="${theme}"][data-mode="${mode}"]{${Object.entries(
                values,
            )
                .map(([k, v]) => `--${k}:${v};`)
                .join("")}color-scheme:${mode};}`,
    ),
);
const rem = (px) => `${px / 16}rem`;
// Unitless line heights keep their ratio in descendants with another font size.
const ratio = (line, size) => Number((line / size).toFixed(4));
const fixed = [
    ...["serif", "sans", "mono"].map(
        (face) => `--f-${face}:${tokens.type[face]};`,
    ),
    `--measure:${tokens.type.measure};`,
    ...Object.entries(tokens.type.scale).flatMap(
        ([role, { size, line, weight, tracking }]) => [
            `--t-${role}:${weight} ${rem(size)}/${ratio(line, size)};`,
            `--t-${role}-size:${rem(size)};`,
            `--t-${role}-line:${ratio(line, size)};`,
            `--t-${role}-weight:${weight};`,
            ...(tracking ? [`--t-${role}-tracking:${tracking};`] : []),
        ],
    ),
    ...tokens.spacing.map((px) => `--s-${px}:${px}px;`),
    ...Object.entries(tokens.radius).map(([key, px]) => `--r-${key}:${px}px;`),
    ...Object.entries(tokens.motion).map(
        ([key, value]) =>
            `--${key}:${typeof value === "number" ? `${value}ms` : value};`,
    ),
].join("");
const depth = (mode) =>
    Object.entries(tokens.elevation[mode])
        .map(([key, value]) => `--${key}:${value};`)
        .join("");
const systemRules = rules
    .filter((r) => r.includes('data-mode=\"light\"'))
    .map((r) => r.replace('data-mode=\"light\"', 'data-mode=\"system\"'));
const darkRules = rules
    .filter((r) => r.includes('data-mode=\"dark\"'))
    .map((r) => r.replace('data-mode=\"dark\"', 'data-mode=\"system\"'));
writeFileSync(
    "src/styles/tokens.css",
    "/* Generated from web/tokens.json; run node scripts/generate-tokens.mjs. */\n" +
        `:root{${fixed}${depth("light")}}\n` +
        `:root[data-mode="dark"]{${depth("dark")}}\n` +
        rules.join("\n") +
        "\n" +
        systemRules.join("\n") +
        "\n@media(prefers-color-scheme:dark){" +
        darkRules.join("\n") +
        `\n:root[data-mode="system"]{${depth("dark")}}` +
        "}\n",
);
const previews = Object.entries(tokens.themes).flatMap(([theme, modes]) =>
    Object.entries(modes).map(
        ([mode, values]) =>
            `:root[data-mode="${mode}"] [data-theme-preview="${theme}"]{${Object.entries(
                values,
            )
                .map(([k, v]) => `--${k}:${v};`)
                .join("")}}`,
    ),
);
writeFileSync(
    "src/styles/theme-previews.css",
    "/* Generated from web/tokens.json; run pnpm generate:tokens. */\n" +
        previews.join("\n") +
        "\n" +
        previews
            .filter((r) => r.includes('data-mode="light"'))
            .map((r) => r.replace('data-mode="light"', 'data-mode="system"'))
            .join("\n") +
        "\n@media(prefers-color-scheme:dark){" +
        previews
            .filter((r) => r.includes('data-mode="dark"'))
            .map((r) => r.replace('data-mode="dark"', 'data-mode="system"'))
            .join("\n") +
        "}\n",
);
