"""Settings read from the environment. Nothing secret is stored in the repo."""
from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    # The API connects as the least-privilege role; row-level security does the rest.
    database_url: str = os.environ.get(
        "DATABASE_URL", "postgresql://lonestar_api:lonestar_api@localhost/lonestar")
    mcp_database_url: str = os.environ.get(
        "MCP_DATABASE_URL", "postgresql://lonestar_mcp:lonestar_mcp@localhost/lonestar")
    claude_model: str = os.environ.get("LONESTAR_CLAUDE_MODEL", "claude-opus-5-5")
    # Demo mode swaps every outside service (Claude, Outlook, QuickBooks) for a local stand-in.
    demo: bool = os.environ.get("LONESTAR_DEMO", "1") == "1"
    default_threshold: float = float(os.environ.get("LONESTAR_THRESHOLD", "0.85"))
    timezone: str = os.environ.get("LONESTAR_TZ", "America/Chicago")   # the shop's local day
    export_dir: str = os.environ.get("LONESTAR_EXPORT_DIR", "exports")
    upload_dir: str = os.environ.get("LONESTAR_UPLOAD_DIR", "uploads")


def load() -> Config:
    return Config()
