// Generated from web/tokens.json; run pnpm generate:tokens.
export const themeCatalog = [
  {
    "id": "carta",
    "name": "Carta",
    "retired": false
  },
  {
    "id": "ardesia",
    "name": "Ardesia",
    "retired": true
  },
  {
    "id": "salvia",
    "name": "Salvia",
    "retired": false
  },
  {
    "id": "corallo",
    "name": "Corallo",
    "retired": true
  },
  {
    "id": "elettrica",
    "name": "Elettrica",
    "retired": false
  },
  {
    "id": "spunto-prugna",
    "name": "Prugna",
    "retired": false
  },
  {
    "id": "spunto-aegean",
    "name": "Aegean",
    "retired": false
  }
] as const;
export const defaultTheme = themeCatalog[0];
export type BuiltinTheme = (typeof themeCatalog)[number]["id"];
export type Theme = string;
