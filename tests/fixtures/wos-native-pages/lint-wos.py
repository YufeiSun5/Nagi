"""Validate candidate sources with the assembly host's actual WOS linter."""

import argparse
import hashlib
import json
from pathlib import Path
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wos_root", type=Path, help="WOS repository providing the official source linter")
    root = parser.parse_args().wos_root.resolve()
    scripts = root / "wos4-artifacts/scripts"
    if not (scripts / "wos4_automation/code_standard.py").is_file():
        parser.error("WOS source linter unavailable in the selected repository")
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(scripts))
    from wos4_automation.code_standard import lint_text

    results = []
    for scenario in ("dispatch", "inspection"):
        behavior = Path(__file__).parent / scenario / "behavior.json"
        material = json.loads(behavior.read_text(encoding="utf-8"))
        for artifact in [*material["events"], *material["componentConfigs"].values()]:
            source = artifact["source"]
            digest = hashlib.sha256(source.encode("utf-8")).hexdigest()
            checked = lint_text(source, profile="frontend", script_kind="frontend-component",
                                source_name=artifact["file"])
            results.append({"scenario": scenario, "file": artifact["file"],
                            "sha256_matches": digest == artifact["sourceSha256"],
                            "error_count": checked["summary"]["errorCount"]})
    passed = all(item["sha256_matches"] and item["error_count"] == 0 for item in results)
    print(json.dumps({"status": "passed" if passed else "failed", "sources": results}, ensure_ascii=False))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
