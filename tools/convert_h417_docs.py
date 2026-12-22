"""Rebuild the H417 English Markdown sources from the adjacent WCH PDFs (PyMuPDF 1.27.1)."""
from pathlib import Path
import re

# PDF FALLBACK: the previous Markdown lacks the revised tables and their cell coordinates.
import pymupdf


DOCS = Path(__file__).resolve().parents[1] / "data" / "sources" / "H417" / "Datasheets"


def page_rows(page):
    # Keep PDF reading order: a vertically centred pin label can be below
    # the first line of a multiline AF cell. Only join adjacent aligned cells.
    row = []
    baseline = 0
    for block in page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]:
        for line in block["lines"]:
            text = " ".join("".join(s["text"] for s in line["spans"]).split())
            if not text:
                continue
            y = line["bbox"][1]
            if row and abs(y - baseline) > 2:
                yield " ".join(row)
                row = []
            if not row:
                baseline = y
            row.append(text)
    if row:
        yield " ".join(row)


def convert(path):
    lines = []
    pins = False
    remap = None
    with pymupdf.open(path) as doc:
        for page in doc:
            lines.extend([f"### PDF page {page.number + 1}", "", "```text"])
            for row in page_rows(page):
                if row.startswith("Table 2-1-1 CH32H417"):
                    pins = True
                elif row.startswith("Chapter 3 "):
                    pins = False
                if pins:
                    row = row.replace("（", "(").replace("）", ")")
                    # Separate adjacent AF cells and superscript notes from the signal.
                    row = re.sub(r"(\(AF\d+\))(?=[A-Z])", r"\1/", row)
                    row = re.sub(r"(?<=[A-Z0-9])\((\d+)\)", r" (\1)", row)
                    # The footnoted PC13..15 labels sit above their package numbers.
                    if re.fullmatch(r"(?:\d+|-) (?:\d+|-) (?:\d+|-)", lines[-1]) and re.match(r"^P[A-F]\d+ ", row):
                        row = lines.pop() + " " + row
                    # The remap column can continue after a page header and AF cells.
                    if re.fullmatch(r"UHSIF_PORT\d+", row):
                        remap = len(lines)
                    elif remap is not None and re.fullmatch(r"\d*_\d/?", row):
                        lines[remap] += row
                        remap = None
                        continue
                    if lines[-1].endswith("(") and re.match(r"^\d+\)", row):
                        row = lines.pop()[:-1] + " (" + row
                    if re.match(r"^(?:(?:\d+|-) (?:\d+|-) (?:\d+|-) |[A-Z][\w/]*_\w+ )", row):
                        remap = None
                        row = "## " + row
                lines.append(row)
            lines.extend(["```", ""])
    path.with_suffix(".md").write_text("\n".join(lines), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    for name in ("CH32H417DS0.PDF", "CH32H417RM.PDF"):
        convert(DOCS / name)
