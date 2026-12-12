"""Owner operations routes must precede the plugin's arbitrary-route dispatcher."""

import pytest
from conftest import PUBLIC_URL


@pytest.mark.anyio
async def test_capture_diagnostics_have_a_specific_owner_session_route(server):
    client = server.client
    setup = await client.post(
        "/api/v1/setup",
        json={
            "code": server.services.setup_code,
            "password": "Synthetic route fixture password",
        },
    )
    assert setup.status_code == 204
    response = await client.get("/api/v1/plugins/email-in/operations")
    assert response.status_code == 200, response.text
    assert response.json() == {"deliveries": []}
    # Cookie-authenticated decisions retain the ordinary Origin requirement.
    refused = await client.post(
        "/api/v1/plugins/email-in/capture-review",
        json={
            "id": "a" * 64,
            "action": "skip",
        },
    )
    assert refused.status_code == 403
    headers = {"Origin": PUBLIC_URL}
    unavailable = await client.post(
        "/api/v1/plugins/email-in/capture-review",
        headers=headers,
        json={"id": "a" * 64, "action": "skip"},
    )
    assert unavailable.status_code == 404  # Explicitly disabled plugin cannot consume an item.
