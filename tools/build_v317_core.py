#!/usr/bin/env python3
"""Assemble the V317 integration profile, not a catalog model."""
import re
from pathlib import Path

import yaml

SOURCES = Path(__file__).resolve().parents[1] / "data" / "sources" / "V317"


def load(name):
    return yaml.safe_load((SOURCES / name).read_text(encoding="utf-8"))


def pin_type(name):
    if re.fullmatch(r"P[A-E](?:1[0-5]|[0-9])", name):
        return "io"
    if name.startswith(("VSS", "VREF-")):
        return "ground"
    if name.startswith(("VDD", "VIO", "VBAT", "VREF+")):
        return "power"
    return {"NRST": "reset", "BOOT0": "boot", "NC": "nc"}.get(name, "sys")


def assemble():
    model = load("CH32V317-core.yaml")
    routing = load("CH32V317-routing.yaml")
    packages = load("Datasheets/CH32V317_pin_map.yaml")["packages"]
    model["packages"] = packages
    names = {name for package in packages.values() for aliases in package.values()
             for name in (aliases if isinstance(aliases, list) else [aliases])}
    model["pins"] = {name: {"type": pin_type(name)} for name in sorted(names)}
    for pid, peripheral in model["peripherals"].items():
        if pid in routing["peripherals"]:
            peripheral["remaps"] = routing["peripherals"][pid]["remaps"]
    model["codegen"]["remap"] = routing["codegen"]["remap"]
    return model


if __name__ == "__main__":
    print(yaml.safe_dump(assemble(), sort_keys=False), end="")
