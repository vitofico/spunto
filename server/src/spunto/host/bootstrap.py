"""Shared plugin wiring. Callers own discovery, task startup and shutdown."""

from spunto.ai.vectors import VectorIndex
from spunto.core.attachments import Attachments
from spunto.core.plugin_notes import PluginNotes
from spunto.host.runtime import Host


def workspace_settings(settings, workspace_id):
    data_dir = settings.data_dir / "workspaces" / workspace_id
    attachments_dir = settings.attachments_dir / workspace_id
    for directory in (data_dir, attachments_dir):
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    return settings.model_copy(
        update={
            "data_dir": data_dir,
            "attachments_dir": attachments_dir,
            "backup_dir": settings.backup_dir / workspace_id,
        }
    )


def plugin_host(store, settings, gateway):
    return Host(
        store,
        settings,
        notes_factory=PluginNotes,
        attachments_factory=Attachments,
        gateway=gateway,
        vectors=VectorIndex(store, gateway),
    )
