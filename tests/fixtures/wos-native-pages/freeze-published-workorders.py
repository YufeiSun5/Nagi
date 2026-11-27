"""Freeze one native work-order page against the host's verified published backend."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wos_root", type=Path)
    parser.add_argument("frontend_task", type=Path)
    parser.add_argument("backend_task", type=Path)
    parser.add_argument("--unbound", action="store_true", help="Freeze the native page shell with an empty runtime variable")
    args = parser.parse_args()
    root = args.wos_root.resolve()
    scripts = root / "wos4-artifacts/scripts"
    sys.path.insert(0, str(scripts))
    from wos4_automation.business_chain import inspect
    from wos4_automation.code_standard import lint_text
    from wos4_automation.host_runtime import atomic_json, file_mutex, read_json, resolve_path

    tasks = root / "wos4-artifacts/tasks"
    task = resolve_path(root, args.frontend_task, within=tasks)
    spec_path = task / "assets/published-workorders-task.json"
    spec = read_json(spec_path)
    registration = resolve_path(task, spec["registration"], within=task / "tests")
    journal = resolve_path(task, spec["blankJournal"], within=task / "snapshots")
    final = resolve_path(task, spec["registeredDirectory"], within=task / "assets")
    native = read_json(journal)
    subject = native["subject"]
    expected = {"operation": spec["operationId"], "directory": spec["registeredDirectory"],
                "resource": spec["resource"], "page_guid": spec["fileGuid"], "page_code": spec["pageId"]}
    blank = journal.with_name("blank.json")
    if (subject | expected != subject or native["phase"] != "blank" or native.get("pending")
            or native.get("native_receipt") or native["blank_sha256"] != digest(blank)):
        raise SystemExit("Current native blank and independent assembly operation are required")
    authority = None if args.unbound else inspect(root, args.backend_task, "release")
    if authority is not None and authority.get("status") != "verified":
        raise SystemExit("Published and running backend unverified: " + authority.get("reason", "unknown"))

    final.parent.mkdir(exist_ok=True)
    with file_mutex(journal.with_name("freeze-published-workorders.mutex"), timeout=0):
        if final.exists():
            raise SystemExit("The native work-order material directory already exists")
        with TemporaryDirectory(dir=final.parent) as temp:
            temporary = Path(temp)
            release = temporary / "release.json"
            if authority is not None:
                atomic_json(release, authority)
            prepared = temporary / "materials"
            subprocess.run(["node", str(Path(__file__).with_name("generate-published-workorders.mjs")), str(prepared),
                            subject["page_name"], "maintenance-published:" + subject["page_guid"],
                            *([str(release)] if authority is not None else [])], check=True)
            candidates = task / "assets/script-source/frontend" / subject["page_code"]
            candidates.mkdir(parents=True, exist_ok=True)
            sources = sorted((prepared / "frontend-sources").glob("*.js"))
            for source in sources:
                checks = lint_text(source.read_text(), profile="frontend", script_kind="frontend-component",
                                   source_name=source.stem)
                staged = candidates / source.name
                if checks["summary"]["errorCount"] or (staged.exists() and digest(source) != digest(staged)):
                    raise SystemExit("Source could not be frozen: " + source.name)
            files = {name + ".json": digest(prepared / (name + ".json"))
                     for name in ("layout", "static", "variables", "behavior", "bindings")}
            plan = {"schema": 1, "status": "prepared-not-platform-verified", "provider": "nagi", "production": False,
                    "workflow": subject["page_code"], "operationId": subject["operation"], "session": subject["session"],
                    "subject": {"resource": subject["resource"], "name": subject["page_name"],
                                "model": {"id": subject["page_model_id"], "guid": subject["page_model_guid"]},
                                "file": {"id": subject["platform_id"], "guid": subject["page_guid"], "version": 0}},
                    "inputs": {"baselineSha256": digest(blank), "registrationSha256": digest(registration)}, "files": files}
            atomic_json(prepared / "assembly-plan.json", plan)
            if authority is not None:
                shutil.copyfile(release, prepared / "release-proof.json")
            for source in sources:
                staged = candidates / source.name
                if not staged.exists():
                    with staged.open("xb") as output:
                        output.write(source.read_bytes())
            prepared.rename(final)
            status = "published-materials-frozen" if authority is not None else "unbound-page-shell-frozen"
            proof = {"releaseProofSha256": digest(final / "release-proof.json")} if authority is not None else {}
            atomic_json(spec_path, spec | {"state": status, "runtimeBound": authority is not None, "hashes": files} | proof)
    print(json.dumps({"status": status, "directory": str(final), "files": files}))


if __name__ == "__main__":
    main()
