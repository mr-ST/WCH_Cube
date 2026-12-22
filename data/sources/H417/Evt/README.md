# EVT

`EXAM/SRC` tracks the [WCH CH32H417EVT archive](https://www.wch.cn/downloads/CH32H417EVT_ZIP.html)
**1.81** (2026-11-17). The archive version differs from the standard peripheral
library version **1.8** in `ch32h417.h`.

Archive SHA-256: `1c0d6ea723c2cf6caf4b069aa16e2d2a283d8296c5efc26521bf07bf44dcd4da`.
All 88 files match `EVT/EXAM/SRC` after CRLF to LF normalization. Keep the
vendor notices and use restrictions. To verify a refresh, compare both the
relative paths and the normalized bytes, then run `python tools/verify_sdk_names.py`
from the repository root.

The examples outside `EXAM/SRC`, board files and package lists remain from
the September 2026 snapshot (1.6 baseline). Do not treat them as 1.81 examples.
PlatformIO builds use their own framework package, not this reference tree.

The extraction sources remain RM 1.7 and DS 1.8 until their Markdown and parsers
are migrated together. WCH also publishes [RM 1.8](https://www.wch-ic.com/downloads/CH32H417RM_PDF.html)
and [DS 1.9](https://www.wch-ic.com/downloads/CH32H417DS0_PDF.html).

