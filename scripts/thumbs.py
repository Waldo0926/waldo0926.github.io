#!/usr/bin/env python3
"""Cut a small cover for every post that has a picture, into assets/thumbs/.

    pip install pillow
    python3 scripts/thumbs.py          # make the missing ones
    python3 scripts/thumbs.py --all    # redo everything (after changing a picture)

The cover is the top left part of the first picture in the post, because that
is where the diagrams keep their title. The file is named after the post, and
_includes/post-row.html shows it when it exists. Posts without a picture just
have no cover.
"""
import re
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "thumbs"
WIDTH, HEIGHT = 400, 250
PICTURE = re.compile(r"(?:!\[[^\]]*\]\(|<img[^>]*?src=\")(?:\{\{\s*')?(/assets/[^)\"'\s]+)")


def main():
    redo = "--all" in sys.argv
    OUT.mkdir(exist_ok=True)
    made = 0
    for post in sorted((ROOT / "_posts").glob("*.md")):
        found = PICTURE.search(post.read_text(encoding="utf-8"))
        if not found:
            continue
        slug = re.sub(r"^\d{4}-\d{2}-\d{2}-", "", post.stem)
        target = OUT / f"{slug}.webp"
        if target.exists() and not redo:
            continue
        with Image.open(ROOT / found.group(1).lstrip("/")) as picture:
            picture = picture.convert("RGB")
            size = (WIDTH, round(picture.height * WIDTH / picture.width))
            picture = picture.resize(size, Image.LANCZOS)
            picture = picture.crop((0, 0, WIDTH, min(HEIGHT, size[1])))
            picture.save(target, quality=78, method=6)
        made += 1
    print(f"made {made} covers in {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
