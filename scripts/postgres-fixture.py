"""Create roles on the disposable PostgreSQL 18 service used by CI."""
import os
import secrets
from urllib.parse import quote, urlsplit, urlunsplit
import psycopg
from psycopg import sql

admin = os.environ["SPUNTO_TEST_POSTGRES_ADMIN_URL"]
parsed = urlsplit(admin)
if parsed.hostname != "127.0.0.1" or parsed.path != "/spunto_ci":
    raise SystemExit("Expected disposable loopback spunto_ci")
with psycopg.connect(admin) as connection, open(os.environ["GITHUB_ENV"], "a") as output:
    output.write(f"SPUNTO_TEST_POSTGRES_ADMIN_URL={admin}\n")
    for role, variable in (
        ("spunto_runtime", "SPUNTO_TEST_POSTGRES_URL"),
        ("spunto_identity", "SPUNTO_TEST_IDENTITY_URL"),
    ):
        # Actions supplies pre-masked values. Local runs generate them in memory.
        password = os.environ.get(f"{variable}_PASSWORD") or secrets.token_urlsafe(32)
        connection.execute(sql.SQL(
            "CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB "
            "NOCREATEROLE NOINHERIT NOBYPASSRLS"
        ).format(sql.Identifier(role), sql.Literal(password)))
        authority = f"{role}:{quote(password, safe='')}@{parsed.hostname}:{parsed.port}"
        url = urlunsplit((parsed.scheme, authority, parsed.path, "", ""))
        output.write(f"{variable}={url}\n")
    connection.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
    connection.execute("REVOKE ALL ON DATABASE spunto_ci FROM PUBLIC")
    connection.execute("GRANT CONNECT ON DATABASE spunto_ci TO spunto_runtime,spunto_identity")
    connection.execute("GRANT TEMPORARY ON DATABASE spunto_ci TO spunto_runtime")
