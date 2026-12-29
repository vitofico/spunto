"""Immutable recordings remain attached; only an owner-accepted diff edits text."""

import re

from spunto.ai.errors import AIError
from spunto.core.quiet_changes import finish_recordings
from spunto.core.tool_inputs import AUDIO_MIMES as MIMES
from spunto.host import Ctx, Plugin
from spunto.host.language import tr
from spunto.host.manifest import ManifestError
from spunto.host.storage import encoded
from spunto.host.vocabulary import success_feedback
from spunto.plugins._capture import (
    audio_duration,
    bounded,
    clean,
    current,
    identity,
    input_refused,
    link,
    markdown,
    markdown_output,
    text,
)

plugin = Plugin("voice-memos")
NO_SPEECH = "No speech was found in this recording."


@plugin.on("attachment.added")
@plugin.on("note.saved")
@plugin.job("transcribe")
async def process(
    ctx: Ctx,
    note_id: str | None = None,
    note_version: int | None = None,
    attachment_id: str | None = None,
):
    if note_id is None:
        return None
    note = await ctx.capture.note(note_id, note_version=note_version)
    if note is None:
        return text(tr("That source is unavailable."))
    attachments = [
        attachment
        for attachment in await ctx.attachments.list(note_id)
        if attachment["mime"] in MIMES
    ]
    if not attachments:
        return text(tr("This note has no supported recording."))
    explicit = (ctx.operation or "").startswith("command:")
    pending, values, skipped = [], [], []
    for attachment in attachments:
        key = identity(note_id, attachment["sha256"])
        receipt = await ctx.storage.records.get("recordings", key)
        if explicit and receipt and receipt.get("error"):
            receipt = None
        if receipt and receipt.get("complete"):
            if not receipt.get("words"):
                continue
            proposal = await ctx.capture.proposal_state(note_id, receipt.get("suggestion_id"))
            if proposal and proposal["status"] in {"accepted", "dismissed"}:
                continue
            if (
                proposal
                and proposal["status"] == "pending"
                and proposal["note_version"] == note["version"]
            ):
                values.append(receipt)
                continue
            # Reuse words after the owner changes a comment. A superseded proposal
            # is not an owner decision, and cannot remain the only usable diff.
            receipt = {**receipt, "complete": False}
        if receipt is None:
            if attachment_id and attachment_id != attachment["id"]:
                continue
            audio = await ctx.attachments.read(
                attachment["id"], note_id=note_id, note_version=note["version"]
            )
            duration = await ctx.to_thread(audio_duration, audio, attachment["mime"])
            if not duration:
                skipped.append(tr("This audio format cannot be read. Use WAV or Ogg Opus."))
                continue
            if duration > 3600:
                skipped.append(tr("This recording is longer than one hour."))
                continue
            language = attachment.get("recording_language") or ctx.settings.get("language", "auto")
            words, failure = "", {}
            try:
                transcript = await ctx.ai.transcribe(
                    audio,
                    attachment["mime"],
                    duration_s=duration,
                    language=None if language == "auto" else language,
                    notes=[note],
                )
            except AIError as error:
                if not input_refused(error):
                    raise
                skipped.append(tr(error.detail))
                failure = {
                    "error": error.code,
                    "preview": "This recording could not be transcribed.",
                }
            else:
                words = clean(transcript.text, 100000).strip()
                if not words:
                    skipped.append(tr(NO_SPEECH))
                    failure = {"error": "no_speech", "preview": NO_SPEECH}
            if not await current(ctx, note, attachment):
                return text(tr("The recording source changed."))
            receipt = {
                "attachment_id": attachment["id"],
                "seconds": round(duration, 2),
                "marker_seconds": int(duration),
                "preview": bounded(words, 1800),
                "words": words,
                # A stored failure keeps every later save from sending the recording again.
                "complete": bool(failure),
                **failure,
            }
            try:
                encoded(receipt)
            except ManifestError:
                receipt.update(
                    words="",
                    complete=True,
                    preview="Transcript exceeds the result budget; the recording is kept.",
                )
            await ctx.capture.store_result(
                "recordings", key, note_id, note["version"], receipt, attachment_id=attachment["id"]
            )
        if receipt.get("words"):
            values.append(receipt)
        if not receipt.get("complete"):
            pending.append((key, receipt, attachment))
    if not await current(ctx, note):
        return text(tr("The recording source changed."))
    if not pending:
        if values:
            return text(tr("Transcript proposals are ready; recordings are kept."))
        return text(" ".join(dict.fromkeys(skipped)) or tr("No new transcript was available."))
    body = note["body"]
    if not ctx.settings.get("keep_link", True):
        for attachment in attachments:
            body = re.sub(
                r"\[[^\]\n]*\]\(/a/" + re.escape(attachment["id"]) + r"\)", "", body
            ).strip()
    words = [value["words"] for value in values]
    proposed = "\n\n".join(part for part in (body, *words) if part)
    if len(proposed) > 100000:
        return text(tr("The transcripts are too long to append; recordings are kept."))
    applied = await finish_recordings(ctx, note, proposed, values, pending)
    if applied is None:
        return text(tr("The recording source changed."))
    if applied:
        return success_feedback(tr("Transcript added; recordings are kept."))
    return success_feedback(tr("Transcript proposals are ready; recordings are kept."))


@plugin.command("transcribe")
async def transcribe(ctx: Ctx, note_id: str):
    return await process(ctx, note_id)


@plugin.panel()
async def panel(ctx: Ctx, id: str):
    links = {attachment["id"] for attachment in await ctx.attachments.list(id)}
    receipts = await ctx.storage.records.list("recordings", note_id=id)
    values = [row["data"] for row in receipts if row["data"]["attachment_id"] in links]
    if not values:
        return None
    return markdown_output(
        "\n\n".join(
            link(
                f"Recording {int(value['seconds']) // 60}:{int(value['seconds']) % 60:02d}",
                "/a/" + value["attachment_id"],
            )
            + "\n\n"
            + markdown(value["preview"] if value.get("words") else tr(value["preview"]))
            for value in values
        )
    )
