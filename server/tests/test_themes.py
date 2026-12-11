"""Colour-only theme safety, shared catalog and durable owner/device selection."""

import copy
import json
from pathlib import Path
from urllib.parse import quote

import pytest
from conftest import PUBLIC_URL

from spunto.api.plugins import Preferences
from spunto.host.themes import contrast, theme_catalog, theme_errors, theme_ids, theme_manifest


def test_all_builtin_themes_match_source_and_pass_unrounded_contrast():
    source = json.loads((Path(__file__).parents[2] / "web/tokens.json").read_text())
    assert theme_ids() == (
        "carta",
        "ardesia",
        "salvia",
        "corallo",
        "elettrica",
        "spunto-prugna",
        "spunto-aegean",
    )
    assert theme_catalog() == source["catalog"]
    for theme in theme_ids():
        assert theme_errors(source["themes"][theme]) == []
        assert theme_manifest(theme) == {"id": theme, "tokens": 1, **source["themes"][theme]}
    assert contrast("#000000", "#FFFFFF") == 21
    assert contrast("#512D94", "#512D94") == 1
    theme_schema = Preferences.model_json_schema()["properties"]["theme"]
    assert "enum" not in theme_schema
    assert theme_schema["anyOf"] == [
        {"maxLength": 24, "minLength": 2, "type": "string"},
        {"type": "null"},
    ]


def test_invalid_contrast_and_executable_values_are_refused_with_pair_names():
    broken = copy.deepcopy(theme_manifest("corallo"))
    broken["dark"]["ink-3"] = broken["dark"]["sunken"]
    assert any("ink-3 on sunken is 1.00:1 in dark" in error for error in theme_errors(broken))
    broken["light"]["accent"] = "url(https://example.invalid/font)"
    assert "Missing or invalid colour roles in light" in theme_errors(broken)
    assert len(theme_errors({})) == 2
    secondary = copy.deepcopy(theme_manifest("elettrica"))
    secondary["light"]["ink-2"] = secondary["light"]["paper"]
    assert any("ink-2 on paper is 1.00:1 in light" in error for error in theme_errors(secondary))


@pytest.mark.anyio
async def test_new_default_and_saved_retired_selections_survive_fresh_html(server, tmp_path):
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text(
        "<!doctype html><html><body>Synthetic theme fixture</body></html>"
    )
    server.services.settings.web_dir = web
    assert (
        await server.client.post(
            "/api/v1/setup",
            json={"code": server.services.setup_code, "password": "correct horse battery"},
        )
    ).status_code == 204
    assert (await server.client.get("/api/v1/settings")).json()["theme"] == "carta"
    assert 'data-theme="carta"' in (await server.client.get("/")).text
    async with server.services.store.read() as conn:
        assert not await conn.execute_fetchall("SELECT value FROM setting WHERE key='theme'")
    offered = ["carta", "salvia", "elettrica", "spunto-prugna", "spunto-aegean"]
    manifest = (await server.client.get("/api/v1/plugins/manifest")).json()
    assert [card["id"] for card in manifest["theme_catalog"]] == offered
    for theme in ("carta", "ardesia", "corallo", "elettrica", "spunto-aegean", "spunto-prugna"):
        changed = await server.client.put(
            "/api/v1/settings", json={"theme": theme}, headers={"Origin": PUBLIC_URL}
        )
        assert changed.status_code == 200 and changed.json()["theme"] == theme
        assert (await server.client.get("/api/v1/settings")).json()["theme"] == theme
        assert f'data-theme="{theme}"' in (await server.client.get("/")).text
        manifest = (await server.client.get("/api/v1/plugins/manifest")).json()
        assert manifest["theme"] == theme_manifest(theme)
        assert [card["id"] for card in manifest["theme_catalog"]] == offered
    legacy_cookie = quote(json.dumps({"theme": "spunto-red-ochre", "mode": "dark"}))
    html = (await server.client.get("/", headers={"Cookie": "theme=" + legacy_cookie})).text
    assert 'data-theme="carta"' in html
    assert 'data-mode="dark"' in html
    assert "/api/v1/themes/" not in html

    cookie = quote(json.dumps({"theme": "corallo", "mode": "dark"}))
    assert (
        'data-theme="corallo"'
        in (await server.client.get("/", headers={"Cookie": "theme=" + cookie})).text
    )
    assert (await server.client.get("/api/v1/settings")).json()["theme"] == "spunto-prugna"
    assert 'data-theme="spunto-prugna"' in (await server.client.get("/")).text
    async with server.services.store.write() as conn:
        await conn.execute(
            "UPDATE setting SET value=? WHERE key='theme'", (json.dumps("spunto-red-ochre"),)
        )
    assert (await server.client.get("/api/v1/settings")).json()["theme"] == "carta"
    assert 'data-theme="carta"' in (await server.client.get("/")).text
    manifest = (await server.client.get("/api/v1/plugins/manifest")).json()
    assert manifest["theme"] == theme_manifest("carta")
    assert [card["id"] for card in manifest["theme_catalog"]] == offered
    response = await server.client.put(
        "/api/v1/settings", json={"theme": "spunto-red-ochre"}, headers={"Origin": PUBLIC_URL}
    )
    assert response.status_code == 200 and response.json()["theme"] == "carta"
    async with server.services.store.read() as conn:
        rows = await conn.execute_fetchall("SELECT value FROM setting WHERE key='theme'")
    assert json.loads(rows[0]["value"]) == "carta"
    assert (
        await server.client.put(
            "/api/v1/settings", json={"theme": "untrusted-theme"}, headers={"Origin": PUBLIC_URL}
        )
    ).status_code == 422
