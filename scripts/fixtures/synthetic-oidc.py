#!/usr/bin/env python3
"""Loopback-only synthetic OIDC provider for composed acceptance. Never deploy."""

import base64
import hashlib
import secrets
import time
from urllib.parse import urlencode

import jwt
import uvicorn
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

ISSUER = "http://127.0.0.1:18082"
CLIENT = "spunto-composed-fixture"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PUBLIC = jwt.algorithms.RSAAlgorithm.to_jwk(KEY.public_key(), as_dict=True)
PUBLIC.update(kid="fixture", use="sig", alg="RS256")
codes = {}
app = FastAPI()


@app.get("/.well-known/openid-configuration")
def discovery():
    return {
        "issuer": ISSUER,
        "authorization_endpoint": ISSUER + "/authorize",
        "token_endpoint": ISSUER + "/token",
        "jwks_uri": ISSUER + "/jwks",
        "id_token_signing_alg_values_supported": ["RS256"],
        "code_challenge_methods_supported": ["S256"],
    }


@app.get("/jwks")
def jwks():
    return {"keys": [PUBLIC]}


@app.get("/authorize")
def authorize(request: Request):
    params = dict(request.query_params)
    if (
        params.get("client_id") != CLIENT
        or params.get("redirect_uri")
        != "http://127.0.0.1:18081/api/v1/auth/oidc/callback"
    ):
        return JSONResponse({"error": "invalid_request"}, 400)
    subject = params.get("subject")
    if subject not in {"alice", "bob"}:
        from html import escape

        fields = "".join(
            f'<input type="hidden" name="{escape(k)}" value="{escape(v)}">'
            for k, v in params.items()
            if k != "subject"
        )
        return HTMLResponse(
            '<form method="get">'
            + fields
            + '<button name="subject" value="alice">Synthetic Alice</button>'
            + '<button name="subject" value="bob">Synthetic Bob</button></form>'
        )
    code = secrets.token_urlsafe(24)
    codes[code] = params
    return RedirectResponse(
        params["redirect_uri"]
        + "?"
        + urlencode({"code": code, "state": params["state"]})
    )


@app.post("/token")
async def token(request: Request):
    form = await request.form()
    params = codes.pop(form.get("code"), None)
    if not params:
        return JSONResponse({"error": "invalid_grant"}, 400)
    challenge = (
        base64.urlsafe_b64encode(
            hashlib.sha256(str(form.get("code_verifier", "")).encode()).digest()
        )
        .rstrip(b"=")
        .decode()
    )
    if (
        challenge != params.get("code_challenge")
        or form.get("redirect_uri") != params["redirect_uri"]
    ):
        return JSONResponse({"error": "invalid_grant"}, 400)
    subject = params["subject"]
    claims = {
        "iss": ISSUER,
        "aud": CLIENT,
        "sub": subject,
        "nonce": params["nonce"],
        "iat": int(time.time()),
        "exp": int(time.time()) + 300,
        "email": subject + "@synthetic.invalid",
        "email_verified": True,
        "name": "Synthetic " + subject.title(),
    }
    return {
        "id_token": jwt.encode(
            claims, KEY, algorithm="RS256", headers={"kid": "fixture"}
        ),
        "access_token": "unused-synthetic-access-token",
        "token_type": "Bearer",
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=18082, access_log=False)
