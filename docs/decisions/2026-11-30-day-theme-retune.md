# Retuned light palettes for four themes

The owner liked only Prugna and Carta in light mode. Ardesia and Salvia read as
generic, and Corallo and Elettrica as too loud. Dark modes were fine and are
unchanged. This revises the Ardesia and Salvia light values in historical design
document 05 §8.2 and the original light values of the two bolder themes.
Documents 01 to 05 remain unchanged; `web/tokens.json` is the source of truth.

The four light palettes now follow what Prugna already does:

- **Paper is almost white.** The theme hue is only a trace (OKLCH chroma 0.006
  or less). Corallo and Elettrica had tinted paper, rules and chrome, with
  chrome up to 0.09.
- **The ink carries the colour.** Ink is a deep, tinted colour rather than
  near-black: slate navy (Ardesia), forest (Salvia), wine (Corallo), indigo
  (Elettrica).
- **The accent sits near the ink.** It is a deeper step of the same family at
  chroma 0.07 to 0.09. Corallo keeps 0.135 and Elettrica 0.16 so they stay the
  bolder themes, down from 0.19 and 0.24.
- **A second hue lives only in the soft fills.** Prugna pairs plum with peach;
  Ardesia gets sand, Salvia blush and Corallo pale coral in `accent-soft`, and
  Elettrica keeps a pale cyan `highlight`.

Each theme keeps its hue family, so light and dark still read as one theme, and
every pair passes the contrast check unchanged. Theme IDs, names and
descriptions stay the same, so saved choices and installed packs are
unaffected. `web/tests/fixtures/original-themes.json` now pins the new Ardesia
and Salvia light values; Carta is still pinned as it was.
