// Generated from web/tokens.json; run pnpm generate:tokens.
export const themeCatalog = [
  {
    "id": "spunto-red-ochre",
    "name": "Red Ochre",
    "retired": false
  },
  {
    "id": "carta",
    "name": "Carta",
    "retired": true
  },
  {
    "id": "ardesia",
    "name": "Ardesia",
    "retired": false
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
    "retired": true
  },
  {
    "id": "spunto-prugna",
    "name": "Prugna",
    "retired": false
  }
] as const;
export const defaultTheme = themeCatalog[0];
export type BuiltinTheme = (typeof themeCatalog)[number]["id"];
export type Theme = string;
