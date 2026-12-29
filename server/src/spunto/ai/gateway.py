"""One validated, privacy-checked and accounted boundary for every AI call."""

import asyncio
import base64
import hashlib
import html
import json
import logging
import math
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta
from pathlib import Path

from pydantic import ValidationError

from spunto.ai.adapters import Anthropic, OpenAI
from spunto.ai.errors import AIError
from spunto.ai.output import Output, Transcript, closed_schema, parse_output
from spunto.ai.passages import evidence, source_passages, unfenced
from spunto.ai.profiles import CAPABILITIES, Profile
from spunto.ai.queue import ProfileQueue
from spunto.ai.quota import QuotaExceeded, Usage, action
from spunto.store.db import now_ms

QUIRK_TTL_MS = 24 * 60 * 60 * 1000
STAT_DAYS = 30
log = logging.getLogger("spunto.ai")


def _active_quirk(raw):
    value = json.loads(raw)
    # Older entries have no expiry and may have been stored after a failed retry.
    return value if value.get("expires_at", 0) > now_ms() else {}


class Probe(Output):
    ok: bool


_startup_pool: ContextVar[StartupProbes | None] = ContextVar("startup_probe_pool", default=None)


class StartupProbes:
    """Coalesce synthetic probes only. Normal health refreshes always run afresh."""

    def __init__(self):
        self._tasks = {}

    async def check(self, gateway):
        token = _startup_pool.set(self)
        try:
            return await gateway.health_check()
        finally:
            _startup_pool.reset(token)

    async def run(self, gateway, capability, profile):
        # A frozen Profile includes its SecretStr and every effective model setting.
        key = (getattr(getattr(gateway, "quota", None), "user_id", None), capability, profile)
        if key not in self._tasks:
            task = asyncio.create_task(gateway._probe(capability, profile))
            self._tasks[key] = task

            def discard():
                if self._tasks.get(key) is task:
                    del self._tasks[key]

            def completed(result):
                if result.cancelled() or result.exception() is not None:
                    discard()
                else:
                    asyncio.get_running_loop().call_later(30, discard)

            task.add_done_callback(completed)
        return await asyncio.shield(self._tasks[key])

    async def close(self):
        tasks = list(self._tasks.values())
        self._tasks.clear()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


class Gateway:
    def __init__(
        self, store, settings, *, transport=None, anthropic_client_factory=None, quota=None
    ):
        self.store, self.settings, self.quota = store, settings, quota
        self.transport, self.anthropic_client_factory = transport, anthropic_client_factory
        self.queues = {name: ProfileQueue(p) for name, p in settings.ai_profiles.items()}
        self.adapters = {}
        self.health = []
        self.generation = 0
        from spunto.ai.selection import Selection

        self.selection = Selection(self)

    @property
    def capabilities(self):
        return ["ai." + cap for cap in self.settings.ai_bindings]

    def for_context(self, ctx):
        return ScopedGateway(self, ctx)

    def profile_for(self, capability, plugin_route=None, profile=None):
        capability = capability.removeprefix("ai.")
        if isinstance(profile, Profile):
            configured = self.settings.ai_profiles.get(profile.name)
            if configured is None or profile.base_url != configured.base_url:
                raise AIError("unavailable", "ai_profile_endpoint_changed")
            return profile
        route = plugin_route or {}
        if isinstance(route, str):
            route = json.loads(route)
        name = (
            profile
            or route.get(capability)
            or route.get("ai." + capability)
            or self.settings.ai_bindings.get(capability)
        )
        result = self.settings.ai_profiles.get(name)
        if result is None or not getattr(result, capability + "_model", None):
            raise AIError("unavailable", "ai_capability_unbound")
        return result

    def embedding_profile(self, profile=None):
        return self.profile_for("embed", profile=profile)

    def public_profiles(self):
        return [
            {
                **p.public(),
                "leaves_network": {
                    cap: p.leaves_network(cap) for cap in CAPABILITIES if getattr(p, cap + "_model")
                },
            }
            for p in self.settings.ai_profiles.values()
        ]

    def _adapter(self, profile):
        key = (profile.name, profile.base_url, profile.provider)
        if key not in self.adapters:
            self.adapters[key] = (
                Anthropic(profile, self.anthropic_client_factory)
                if profile.provider == "anthropic"
                else OpenAI(profile, self.transport)
            )
        return self.adapters[key]

    async def close(self):
        for adapter in self.adapters.values():
            await adapter.close()

    async def _notes(
        self, notes, *, external_ok=True, include_evidence=False, source_fingerprints=None
    ):
        ids = [item if isinstance(item, str) else item["id"] for item in notes]
        result = []
        async with self.store.read() as conn:
            for note_id in ids:
                rows = await conn.execute_fetchall(
                    "SELECT id,body,private,machine,origin,trashed_at,created_at,updated_at "
                    "FROM note WHERE id=?",
                    (note_id,),
                )
                if not rows or rows[0]["private"] or rows[0]["machine"] or rows[0]["trashed_at"]:
                    raise AIError("refused", "ai_note_refused")
                if not external_ok and rows[0]["origin"] == "external":
                    raise AIError("refused", "ai_note_refused")
                note = dict(rows[0])
                if include_evidence:
                    parts, fingerprint = await evidence(conn, note)
                    if (
                        source_fingerprints is not None
                        and source_fingerprints[note_id] != fingerprint
                    ):
                        raise AIError("refused", "ai_source_changed")
                    note["evidence_parts"] = parts
                    note["evidence_fingerprint"] = fingerprint
                result.append(note)
        return result

    @staticmethod
    def _fences(notes):
        return "\n".join(
            '<note id="'
            + html.escape(n["id"], quote=True)
            + '" origin="'
            + html.escape(n["origin"], quote=True)
            + '" created_at="'
            + datetime.fromtimestamp(n["created_at"] / 1000, UTC).isoformat()
            + '" updated_at="'
            + datetime.fromtimestamp(n["updated_at"] / 1000, UTC).isoformat()
            + '">'
            + html.escape(n["body"])
            + "</note>"
            for n in notes
        )

    async def _count(self, plugin, capability, outcome, usage):
        day = datetime.now(UTC).date().isoformat()
        async with self.store.write() as conn:
            await conn.execute(
                "INSERT INTO ai_stat(day,plugin_id,capability,outcome,n,input_tokens,"
                "output_tokens) VALUES(?,?,?,?,1,?,?) "
                "ON CONFLICT(day,plugin_id,capability,outcome) DO UPDATE SET "
                "n=ai_stat.n+1,input_tokens=ai_stat.input_tokens+excluded.input_tokens,"
                "output_tokens=ai_stat.output_tokens+excluded.output_tokens",
                (day, plugin, capability, outcome, usage.input_tokens, usage.output_tokens),
            )

    async def _call(
        self, capability, fn, *, plugin_id, priority, profile=None, check=None, quota_seconds=0
    ):
        generation = self.generation
        accounted = False
        usage, reserved = Usage(), None

        def current():
            configured = self.settings.ai_profiles.get(p.name)
            return (
                generation == self.generation
                and configured is not None
                and getattr(configured, capability + "_model") == getattr(p, capability + "_model")
            )

        def unchanged():
            if generation != self.generation:
                raise AIError("unavailable", "ai_configuration_changed")

        def failed(code, status=None):
            log.warning(
                "profile=%s capability=%s plugin=%s code=%s status=%s",
                p.name,
                capability,
                plugin_id,
                code,
                status or "-",
            )

        try:
            p = self.profile_for(capability, profile=profile)
            queue = self.queues[p.name]
            if check:
                check()
            # Charge the space owner's monthly allowance before the call queues.
            if self.quota and (name := action(capability, plugin_id)):
                reserved = await self.quota.reserve(name, seconds=quota_seconds)
            async with queue.slot(plugin_id, priority):
                unchanged()
                async with asyncio.timeout(p.timeout_s):
                    with usage:
                        result, retried = await fn(p, self._adapter(p))
                unchanged()
                if check:
                    check()
                if current():
                    queue.success()
            await self._count(plugin_id, capability, "retried_ok" if retried else "ok", usage)
            accounted = True
            unchanged()
            return result
        except TimeoutError:
            failed("ai_provider_timeout")
            if current():
                queue.pause()
            await self._count(plugin_id, capability, "provider_error", usage)
            raise AIError(
                "provider",
                "ai_provider_timeout",
                retry_after=max(0, queue.paused_until - queue.clock()),
            ) from None
        except AIError as exc:
            if exc.category == "provider":
                failed(exc.code, exc.status)
                if not exc.rejected and current() and p.name in self.queues:
                    self.queues[p.name].pause(exc.retry_after)
                    exc.retry_after = max(
                        0, self.queues[p.name].paused_until - self.queues[p.name].clock()
                    )
            if not accounted:
                await self._count(
                    plugin_id,
                    capability,
                    "quota"
                    if isinstance(exc, QuotaExceeded)
                    else {
                        "validation": "invalid",
                        "provider": "provider_error",
                        "refused": "refused",
                        "unavailable": "refused",
                    }[exc.category],
                    usage,
                )
            raise
        finally:
            if reserved and not usage.sent:
                await self.quota.release(*reserved)

    async def _quirk(self, profile, model, value=None):
        key = "ai:quirk:" + hashlib.sha256((profile.base_url + "\0" + model).encode()).hexdigest()
        if value is not None:
            async with self.store.write() as conn:
                await conn.execute(
                    "INSERT INTO meta(key,value) VALUES(?,?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (key, json.dumps(value)),
                )
            return value
        async with self.store.read() as conn:
            rows = await conn.execute_fetchall("SELECT value FROM meta WHERE key=?", (key,))
        return _active_quirk(rows[0][0]) if rows else {}

    async def _structured(
        self,
        capability,
        output,
        prompt,
        *,
        notes=(),
        purpose="structured",
        plugin_id="core",
        priority=0,
        profile=None,
        check=None,
        image=None,
        mime=None,
        max_note_chars=20000,
        note_char_limits=None,
        redistribute_note_budget=False,
        context_query=None,
        source_fingerprints=None,
        source_chunks=None,
        conversation_context="",
        ask_evidence=None,
        require_local=False,
        review_check=None,
        review_guard=None,
        external_ok=True,
        external_text="",
    ):
        if (
            not isinstance(prompt, str)
            or len(prompt) > 20000
            or not 1 <= max_note_chars <= 100000
            or not isinstance(external_text, str)
            or len(external_text) > 20000
        ):
            raise AIError("validation", "ai_prompt_invalid")
        if external_text and not external_ok:
            raise AIError("refused", "ai_external_refused")
        if (
            not isinstance(conversation_context, str)
            or len(conversation_context) > 6000
            or len(html.escape(conversation_context)) > 6000
            or (conversation_context and (context_query is None or source_fingerprints is None))
        ):
            raise AIError("validation", "ai_context_invalid")
        if (
            context_query is not None
            or source_fingerprints is not None
            or source_chunks is not None
        ):
            notes = tuple(notes)
            note_ids = {item.get("id") if isinstance(item, dict) else item for item in notes}
            if (
                not isinstance(context_query, str)
                or not 1 <= len(context_query) <= 20000
                or not (0 if review_check is not None or ask_evidence is not None else 1)
                <= len(notes)
                <= 8
                or len(note_ids) != len(notes)
                or (
                    source_fingerprints is not None
                    and (
                        not isinstance(source_fingerprints, dict)
                        or set(source_fingerprints) != note_ids
                        or any(
                            not isinstance(value, str)
                            or len(value) != 64
                            or any(c not in "0123456789abcdef" for c in value)
                            for value in source_fingerprints.values()
                        )
                    )
                )
            ):
                raise AIError("validation", "ai_context_invalid")
            source_fingerprints = (
                dict(source_fingerprints) if source_fingerprints is not None else None
            )
            if source_chunks is not None and (
                not isinstance(source_chunks, dict)
                or not set(source_chunks) <= note_ids
                or any(
                    not isinstance(hints, list)
                    or len(hints) > 3
                    or any(
                        not isinstance(hint, dict)
                        or set(hint) != {"ordinal", "text_hash"}
                        or type(hint["ordinal"]) is not int
                        or hint["ordinal"] < 0
                        or not isinstance(hint["text_hash"], str)
                        or len(hint["text_hash"]) != 64
                        or any(c not in "0123456789abcdef" for c in hint["text_hash"])
                        for hint in hints
                    )
                    for hints in source_chunks.values()
                )
            ):
                raise AIError("validation", "ai_context_invalid")
            source_chunks = {
                note_id: [dict(hint) for hint in hints]
                for note_id, hints in (source_chunks or {}).items()
            }
        if note_char_limits is not None:
            notes = tuple(notes)
            note_ids = {item.get("id") if isinstance(item, dict) else item for item in notes}
            if not isinstance(note_char_limits, dict) or any(
                not isinstance(note_id, str)
                or note_id not in note_ids
                or type(limit) is not int
                or not 1 <= limit <= max_note_chars
                for note_id, limit in note_char_limits.items()
            ):
                raise AIError("validation", "ai_note_budget_invalid")
            note_char_limits = dict(note_char_limits)
        if not isinstance(output, type) or not issubclass(output, Output):
            raise TypeError("AI output models must inherit Output")
        closed_schema(output)

        async def invoke(p, adapter):
            generation = self.generation
            model = getattr(p, capability + "_model")
            quirk = await self._quirk(p, model)
            fallback, learned = False, None
            invalid = set()
            for attempt in range(2):
                while True:
                    if check:
                        check()
                    actual = await self._notes(
                        notes,
                        external_ok=external_ok,
                        include_evidence=context_query is not None,
                        source_fingerprints=source_fingerprints,
                    )
                    if redistribute_note_budget:
                        from spunto.ai.passages import evidence_budgets

                        limits = evidence_budgets(actual, max_note_chars)
                    else:
                        limits = note_char_limits
                    remaining = max_note_chars
                    bounded = []
                    for note in actual:
                        if remaining <= 0:
                            break
                        # Only fresh database evidence supplies note text.
                        limit = (
                            limits.get(note["id"], remaining) if limits is not None else remaining
                        )
                        limit = min(remaining, limit)
                        note["body"] = (
                            await asyncio.to_thread(
                                source_passages,
                                note.pop("evidence_parts"),
                                context_query,
                                limit,
                                source_chunks.get(note["id"], ()),
                            )
                            if context_query is not None
                            else note["body"][:limit]
                        )
                        remaining -= len(note["body"])
                        bounded.append(note)
                    actual = bounded
                    authoring = await review_check() if review_check is not None else ""
                    if not isinstance(authoring, str) or len(html.escape(authoring)) > 6000:
                        raise AIError("validation", "ai_context_invalid")
                    if ask_evidence is not None:
                        await ask_evidence[0]()
                    if context_query is not None and actual:
                        # Passage selection runs off-loop; reauthorize after it
                        # yields before any previously read text may leave.
                        await self._notes(
                            [note["id"] for note in actual],
                            external_ok=external_ok,
                            include_evidence=True,
                            source_fingerprints={
                                note["id"]: note["evidence_fingerprint"] for note in actual
                            },
                        )
                    if generation != self.generation:
                        raise AIError("unavailable", "ai_configuration_changed")
                    if review_guard:
                        review_guard()
                    if ask_evidence is not None and ask_evidence[2] is not None:
                        ask_evidence[2]()
                    if check:
                        check()
                    text = prompt + ("\n" + self._fences(actual) if actual else "")
                    if authoring:
                        text += (
                            '\n<authoring-data untrusted="true">'
                            + html.escape(authoring)
                            + "</authoring-data>"
                            "\nThis is a receipt-bound draft to revise, not factual note evidence."
                        )
                    if conversation_context:
                        text += (
                            "\nConversation data explains follow-up intent only; "
                            'it is not note evidence.\n<conversation-data untrusted="true">'
                            + html.escape(conversation_context)
                            + "</conversation-data>"
                        )
                    if external_text:
                        text += (
                            '\n<external-data origin="external">'
                            + html.escape(external_text)
                            + "</external-data>"
                        )
                    try:
                        raw = await adapter.structured(
                            capability,
                            model,
                            text,
                            output,
                            purpose=purpose,
                            mode=quirk.get("mode", "json_schema"),
                            require_local=require_local,
                            schema_prompt=bool(quirk) or attempt > 0,
                            retry=attempt > 0,
                            image=image,
                            mime=mime,
                        )
                        value = parse_output(output, raw, {n["id"] for n in actual})
                        if ask_evidence is not None:
                            ask_evidence[1].update(
                                (n["id"], n["body"][:280].strip()) for n in actual
                            )
                        if learned:
                            await self._quirk(
                                p, model, {**learned, "expires_at": now_ms() + QUIRK_TTL_MS}
                            )
                        return value, attempt > 0 or fallback
                    except AIError as exc:
                        if (
                            exc.status == 400
                            and p.provider == "openai"
                            and not fallback
                            and quirk.get("mode") != "json_object"
                        ):
                            fallback = True
                            quirk = learned = {"mode": "json_object", "schema_prompt": True}
                            continue
                        # A schema repair cannot increase the output budget.
                        if exc.category != "validation" or exc.code == "ai_output_truncated":
                            raise
                        invalid.add("provider_response")
                    except (ValidationError, ValueError, TypeError) as exc:
                        if isinstance(exc, ValidationError):
                            types = {
                                error["type"]
                                for error in exc.errors(
                                    include_input=False, include_context=False, include_url=False
                                )
                            }
                            invalid.update(
                                {
                                    "json_invalid": "json",
                                    "missing": "missing_fields",
                                    "extra_forbidden": "extra_fields",
                                    "value_error": "meaning",
                                }.get(kind, "wrong_types" if kind.endswith("_type") else "schema")
                                for kind in types
                            )
                        else:
                            invalid.add("meaning")
                        if isinstance(exc, ValidationError) and "missing" in types and not quirk:
                            # Remembered only when the retry shows that the schema helps.
                            learned = {"schema_prompt": True}
                    break
            log.warning(
                "plugin=%s capability=%s code=ai_invalid_output validation=%s",
                plugin_id,
                capability,
                ",".join(sorted(invalid)),
            )
            raise AIError("validation", "ai_invalid_output")

        return await self._call(
            capability, invoke, plugin_id=plugin_id, priority=priority, profile=profile, check=check
        )

    async def chat(self, output, prompt, **kwargs):
        return await self._structured("chat", output, prompt, **kwargs)

    async def vision(self, output, image, mime, *, prompt="Describe the image.", **kwargs):
        if (
            mime not in {"image/png", "image/jpeg", "image/webp", "image/gif"}
            or len(image) > self.settings.max_upload_bytes
        ):
            raise AIError("refused", "ai_image_refused")
        return await self._structured("vision", output, prompt, image=image, mime=mime, **kwargs)

    async def embed(
        self,
        texts,
        *,
        kind="query",
        notes=(),
        plugin_id="core",
        priority=0,
        profile=None,
        check=None,
        external_ok=True,
    ):
        if (
            kind not in {"query", "document"}
            or not 1 <= len(texts) <= 32
            or any(not isinstance(t, str) or len(t) > 100000 for t in texts)
        ):
            raise AIError("validation", "ai_embedding_input_invalid")
        if kind == "document" and not notes:
            raise AIError("refused", "ai_document_notes_required")

        async def invoke(p, adapter):
            if check:
                check()
            await self._notes(notes, external_ok=external_ok)
            prefix = p.embed_query_prefix if kind == "query" else p.embed_document_prefix
            result = await adapter.embed(p.embed_model, [prefix + t for t in texts])
            try:
                if (
                    not result
                    or not 1 <= len(result[0]) <= 8192
                    or any(
                        len(v) != len(result[0])
                        or any(type(x) not in {int, float} or not math.isfinite(x) for x in v)
                        for v in result
                    )
                ):
                    raise ValueError
            except TypeError, ValueError:
                raise AIError("validation", "ai_invalid_embedding") from None
            return result, False

        return await self._call(
            "embed", invoke, plugin_id=plugin_id, priority=priority, profile=profile, check=check
        )

    async def dimension(self, profile=None):
        vector = (await self.embed(["dimension probe"], profile=profile))[0]
        norm = sum(float(value) * float(value) for value in vector)
        if not norm or not math.isfinite(norm):
            raise AIError("validation", "ai_invalid_embedding")
        return len(vector)

    async def transcribe(
        self,
        audio,
        mime,
        *,
        duration_s,
        language=None,
        notes=(),
        plugin_id="core",
        priority=0,
        profile=None,
        check=None,
        external_ok=True,
    ):
        if len(audio) > self.settings.max_upload_bytes or not 0 < duration_s <= 3600:
            raise AIError("refused", "ai_audio_refused")
        measured = 0
        if self.quota and self.quota.policy:
            import io
            import wave

            try:
                with wave.open(io.BytesIO(audio)) as recording:
                    duration_s = recording.getnframes() / recording.getframerate()
                    measured = math.ceil(duration_s)
                    if not 0 < measured <= 3600:
                        raise ValueError
            except wave.Error, ValueError, EOFError:
                raise AIError("refused", "ai_audio_duration_unverified") from None

        async def invoke(p, adapter):
            for attempt in range(2):
                if check:
                    check()
                await self._notes(notes, external_ok=external_ok)
                try:
                    result = await adapter.transcribe(p.transcribe_model, audio, mime, language)
                    value = parse_output(Transcript, result, set())
                    value.text = "".join(
                        c for c in value.text if c in "\n\t" or ord(c) >= 32 and ord(c) != 127
                    )
                    if len(value.text) > max(40, duration_s * 40):
                        raise ValueError
                    # A model that loops on silence repeats a phrase over a dozen words or
                    # more. A person can say "no no no no".
                    words = value.text.casefold().split()
                    for size in range(1, 9):
                        times = max(4, math.ceil(12 / size))
                        for i in range(max(0, len(words) - size * times + 1)):
                            if words[i : i + size] * times == words[i : i + size * times]:
                                raise ValueError
                    return value, attempt > 0
                except AIError as exc:
                    if exc.category != "validation":
                        raise
                except ValidationError, ValueError, TypeError:
                    pass
            raise AIError("validation", "ai_invalid_transcript")

        return await self._call(
            "transcribe",
            invoke,
            plugin_id=plugin_id,
            priority=priority,
            profile=profile,
            check=check,
            quota_seconds=measured,
        )

    async def generate_image(self, route, prompt):
        async def invoke(profile, adapter):
            preview = await adapter.generate_image(
                route.model,
                prompt,
                revision=route.route_revision,
                limit=min(self.settings.max_upload_bytes, 10_000_000),
                require_local=route.route_revision is not None and not route.remote,
            )
            return preview, False

        return await self._call(
            "image",
            invoke,
            plugin_id="image-generation",
            priority=0,
            profile=route.profile.with_model("image", route.model),
        )

    async def status(self):
        since = (datetime.now(UTC).date() - timedelta(days=STAT_DAYS - 1)).isoformat()
        async with self.store.read() as conn:
            rows = await conn.execute_fetchall(
                "SELECT MAX(day) AS day,plugin_id,capability,outcome,CAST(SUM(n) AS BIGINT) AS n,"
                "CAST(SUM(input_tokens) AS BIGINT) AS input_tokens,"
                "CAST(SUM(output_tokens) AS BIGINT) AS output_tokens FROM ai_stat WHERE day>=? "
                "GROUP BY plugin_id,capability,outcome "
                "ORDER BY MAX(day) DESC,plugin_id,capability,outcome",
                (since,),
            )
            quirks = await conn.execute_fetchall(
                "SELECT key,value FROM meta WHERE key LIKE 'ai:quirk:%'"
            )
        return {
            "capabilities": self.capabilities,
            "profiles": self.public_profiles(),
            "bindings": self.settings.ai_bindings,
            "health": self.health,
            "stats": [dict(r) for r in rows],
            "quota": await self.quota.status() if self.quota else None,
            "quirks": [quirk for r in quirks if (quirk := _active_quirk(r["value"]))],
            "model_selection": self.selection.status(),
        }

    async def _probe(self, cap, p):
        if cap == "chat":
            await self.chat(Probe, 'Return {"ok":true}.', purpose="health", profile=p)
        elif cap == "embed":
            return await self.dimension(profile=p)
        elif cap == "vision":
            # A valid 64×64 RGB PNG exercises the same path as a note image.
            image = base64.b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdL"
                "ep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I"
                "8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC"
            )
            await self.vision(
                Probe,
                image,
                "image/png",
                prompt='Return {"ok":true}.',
                purpose="health",
                profile=p,
            )
        else:
            await self.transcribe(
                Path(__file__).with_name("health.wav").read_bytes(),
                "audio/wav",
                duration_s=1,
                profile=p,
            )

    async def health_check(self):
        generation = self.generation
        settings = self.settings
        capabilities = {}
        for cap, name in settings.ai_bindings.items():
            capabilities.setdefault(name, []).append(cap)
        # One slow provider must not delay the others. Checks of one profile stay in
        # order, because each of them lifts the pause that the previous one can set.
        checked = await asyncio.gather(
            *(
                self._check_profile(settings, name, caps, generation)
                for name, caps in capabilities.items()
            )
        )
        if generation == self.generation:
            rows = {row["capability"]: row for results in checked for row in results}
            self.health = [rows[cap] for cap in settings.ai_bindings]
        return self.health

    async def _check_profile(self, settings, name, capabilities, generation):
        p = settings.ai_profiles[name]
        results = []
        for cap in capabilities:
            if generation != self.generation:
                break
            self.queues[name].paused_until = 0
            row = {
                "capability": cap,
                "profile": name,
                "model": getattr(p, cap + "_model"),
                "leaves_network": p.leaves_network(cap),
                "checked_at": datetime.now(UTC)
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z"),
            }
            try:
                pool = _startup_pool.get()
                dimension = await pool.run(self, cap, p) if pool else await self._probe(cap, p)
                if cap == "embed":
                    row["dimension"] = dimension
                row.update(ok=True, code=None, fix_hint=None)
                quirk = await self._quirk(p, row["model"])
                if quirk:
                    row["fix_hint"] = (
                        "This provider needs the schema in the prompt; answers are still validated."
                    )
            except AIError as exc:
                hint = "Check the configured model and provider endpoint."
                if exc.status in {401, 403}:
                    hint = "Check SPUNTO_AI_" + name.upper() + "_API_KEY."
                elif exc.status == 404:
                    hint = (
                        "Model or endpoint not found; install the configured model "
                        "and check BASE_URL."
                    )
                elif exc.code == "ai_profile_paused":
                    hint = "Provider calls are paused after an outage; retry after the backoff."
                row.update(ok=False, code=exc.code, fix_hint=hint)
            results.append(row)
        return results


class ScopedGateway:
    def __init__(self, gateway, ctx):
        self.gateway, self.ctx = gateway, ctx

    def available(self, capability):
        try:
            self._options(capability.removeprefix("ai."), {})
            return True
        except AIError, PermissionError:
            return False

    def _options(self, capability, kwargs):
        ctx = self.ctx
        ctx.check("ai." + capability)
        if "review_check" in kwargs or "review_guard" in kwargs:
            raise AIError("refused", "ai_authoring_refused")
        if "ask_evidence" in kwargs and (ctx.plugin_id != "ask" or capability != "chat"):
            raise AIError("refused", "ai_authoring_refused")
        review_conversation = kwargs.pop("review_conversation", None)
        authoring_target = kwargs.pop("authoring_target", False)
        if review_conversation is not None:
            if ctx.plugin_id != "ask" or capability != "chat" or type(authoring_target) is not bool:
                raise AIError("refused", "ai_authoring_refused")
            ctx.check("notes.review")
            from spunto.plugins.ask.writes import review_checker

            kwargs["review_check"], kwargs["review_guard"] = review_checker(
                ctx, review_conversation, authoring_target
            )
        elif authoring_target:
            raise AIError("refused", "ai_authoring_refused")
        prompt = kwargs.get("prompt", "")
        note_ids = {
            note.get("id") if isinstance(note, dict) else note for note in kwargs.get("notes", ())
        }
        for note_id, body in getattr(ctx, "_borrowed_notes", {}).items():
            if unfenced(body, prompt) or (
                note_id not in note_ids
                and unfenced(
                    body, kwargs.get("external_text", ""), kwargs.get("conversation_context", "")
                )
            ):
                raise AIError("refused", "ai_unfenced_note")
        route = ctx._host.states[ctx.plugin_id].get("ai_route") or {}
        profile = self.gateway.profile_for(capability, route)
        return {
            **kwargs,
            "profile": profile,
            "plugin_id": ctx.plugin_id,
            "priority": kwargs.get("priority", 2 if ctx.unattended else 0),
            "check": lambda: ctx.check("ai." + capability),
            "external_ok": getattr(ctx, "principal", None) is None or ctx.principal.external_ok,
        }

    async def chat(
        self, output, prompt, *, ask_chat_model=None, ask_model_local_only=False, **kwargs
    ):
        options = self._options("chat", {**kwargs, "prompt": prompt})
        if ask_chat_model is not None:
            if self.ctx.plugin_id != "ask":
                raise AIError("refused", "ai_model_invalid")
            profile = options["profile"]
            choices = await self.gateway.selection.ask_models(profile)
            if ask_model_local_only and ask_chat_model in choices["external_models"]:
                raise AIError("refused", "ai_model_locality_changed")
            if ask_chat_model not in choices["models"]:
                raise AIError("validation", "ai_model_invalid")
            # Refresh the permission and destination after provider inventory I/O.
            options = self._options("chat", {**kwargs, "prompt": prompt})
            if options["profile"] != profile:
                raise AIError("unavailable", "ai_configuration_changed")
            options["profile"] = profile.with_model("chat", ask_chat_model)
            # A router can reload while inference waits in the profile queue.
            options["require_local"] = ask_chat_model not in choices["external_models"]
        return await self.gateway.chat(output, **options)

    async def embed(self, texts, **kwargs):
        options = self._options("embed", kwargs)
        if kwargs.get("kind", "query") == "query" and any(
            unfenced(body, *texts) for body in getattr(self.ctx, "_borrowed_notes", {}).values()
        ):
            raise AIError("refused", "ai_unfenced_note")
        return await self.gateway.embed(texts, **options)

    async def vision(self, output, image, mime, **kwargs):
        return await self.gateway.vision(output, image, mime, **self._options("vision", kwargs))

    async def transcribe(self, audio, mime, **kwargs):
        return await self.gateway.transcribe(audio, mime, **self._options("transcribe", kwargs))
