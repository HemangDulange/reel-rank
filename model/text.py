"""Ids and title normalisation shared with the web app (must match web/src/lib/ranking.ts)."""

from __future__ import annotations

import re
import unicodedata

_NON_WORD = re.compile(r"[^\w]+", re.ASCII)


def slug(s: str) -> str:
    return _NON_WORD.sub("-", unicodedata.normalize("NFKD", s.lower())).strip("-")


def film_id(title: str, year: int | None, kind: str = "movie") -> str:
    return f"{slug(title)}-{year or 'x'}" + ("-tv" if kind == "tv" else "")


def norm_title(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", str(s or "").lower()))
