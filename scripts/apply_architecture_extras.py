"""Apply local architecture extras onto the generated essay library.

Use this when the Eidos MDX source is not available. Re-run after editing
files in content/architecture/.

  python scripts\\apply_architecture_extras.py
"""

from __future__ import annotations

import html
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from generate_architecture_pages import (  # noqa: E402
    TIER_LABELS,
    architecture_table,
    article_page,
    library_nav,
    load_extra_topics,
    merge_topics,
    overview_page,
)

OUTPUT = ROOT / "site" / "architecture"
TABLE = ROOT / "content" / "architecture-topics.md"
NAV_RE = re.compile(r'<nav id="toc"[\s\S]*?</nav>')
PAGER_RE = re.compile(r'<nav class="article-pager"[^>]*>[\s\S]*?</nav>')
ROW_RE = re.compile(
    r"^\| \d+ \| (?P<id>\S+) \| (?P<tier>Basic|Intermediate|Advanced) \| "
    r"(?P<category>.+?) \| (?P<title>.+?) \| \[Read\]\(\.\./site/architecture/"
    r"(?P<tier_dir>basic|intermediate|advanced)/(?P<slug>[^)]+)\.html\) \|"
)
LABEL_TO_TIER = {label: key for key, label in TIER_LABELS.items()}


def load_catalog_topics() -> list[dict[str, object]]:
    topics: list[dict[str, object]] = []
    extra_ids = {topic["id"] for topic in load_extra_topics()}
    for line in TABLE.read_text(encoding="utf-8").splitlines():
        match = ROW_RE.match(line)
        if not match:
            continue
        topic_id = match.group("id")
        if topic_id in extra_ids:
            continue
        topics.append(
            {
                "id": topic_id,
                "title": match.group("title").replace("\\|", "|"),
                "tier": LABEL_TO_TIER[match.group("tier")],
                "category": match.group("category").replace("\\|", "|"),
                "slug": match.group("slug"),
                "publishOrder": 0,
            }
        )
    for index, topic in enumerate(topics, start=1):
        topic["publishOrder"] = index
    return topics


def pager_html(
    previous: dict[str, object] | None,
    following: dict[str, object] | None,
) -> str:
    chunks = ['<nav class="article-pager" aria-label="Adjacent topics">']
    if previous:
        chunks.append(
            f'<a href="../{previous["tier"]}/{previous["slug"]}.html">← '
            f'<span>{html.escape(str(previous["title"]))}</span></a>'
        )
    else:
        chunks.append("<span></span>")
    if following:
        chunks.append(
            f'<a class="next" href="../{following["tier"]}/{following["slug"]}.html">'
            f'<span>{html.escape(str(following["title"]))}</span> →</a>'
        )
    chunks.append("</nav>")
    return "".join(chunks)


def replace_nav(path: Path, html: str) -> None:
    original = path.read_text(encoding="utf-8")
    updated, count = NAV_RE.subn(html, original, count=1)
    if count != 1:
        raise SystemExit(f"Could not replace topic nav in {path}")
    path.write_text(updated, encoding="utf-8")


def replace_pager(path: Path, html: str) -> None:
    original = path.read_text(encoding="utf-8")
    updated, count = PAGER_RE.subn(html, original, count=1)
    if count != 1:
        raise SystemExit(f"Could not replace pager in {path}")
    path.write_text(updated, encoding="utf-8")


def main() -> None:
    extras = load_extra_topics()
    if not extras:
        raise SystemExit(f"No extras found in {ROOT / 'content' / 'architecture'}")

    topics = merge_topics(load_catalog_topics(), extras)
    extra_slugs = {str(topic["slug"]) for topic in extras}

    (OUTPUT / "index.html").write_text(overview_page(topics), encoding="utf-8")
    TABLE.write_text(architecture_table(topics), encoding="utf-8")

    for index, topic in enumerate(topics):
        previous = topics[index - 1] if index else None
        following = topics[index + 1] if index + 1 < len(topics) else None
        path = OUTPUT / str(topic["tier"]) / f'{topic["slug"]}.html'
        if str(topic["slug"]) in extra_slugs:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(
                article_page(topic, topics, previous, following),
                encoding="utf-8",
            )
            continue
        if not path.exists():
            raise SystemExit(f"Missing generated page: {path}")
        replace_nav(
            path,
            library_nav(topics, current_slug=str(topic["slug"]), from_article=True),
        )
        if previous and str(previous["slug"]) in extra_slugs:
            replace_pager(path, pager_html(previous, following))
        elif following and str(following["slug"]) in extra_slugs:
            replace_pager(path, pager_html(previous, following))

    print(f"Applied {len(extras)} extra architecture page(s). Library now has {len(topics)} topics.")


if __name__ == "__main__":
    main()
