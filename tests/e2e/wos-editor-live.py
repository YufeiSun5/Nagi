#!/usr/bin/env python3
"""Compare legacy and grouped editor reads through the installed Nagi workflow bridge."""

import argparse
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit


class BenchmarkError(Exception):
    """A stable benchmark failure code that can be included in evidence."""


def require(condition, code):
    if not condition:
        raise BenchmarkError(code)


def code_of(error, default):
    value = str(error)
    return value if re.fullmatch(r"[a-z][a-z0-9]*(?:_[a-z0-9]+)+", value) and len(value) <= 96 else default


def elapsed(start):
    return round((time.monotonic() - start) * 1000, 3)


class Bridge:
    """Reuse one installed stdio connection without logging tool payloads."""

    def __init__(self, directory, root):
        entry = directory / "codex-plugin/nagi-mcp-stdio.mjs"
        node = shutil.which("node")
        require(node and entry.is_file(), "installed_workflow_bridge_unavailable")
        self.child = subprocess.Popen(
            [node, str(entry)], cwd=root, env={**os.environ, "NAGI_DATA_DIR": str(directory)},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True,
        )
        self.buffer = b""
        self.request_id = 0
        self.calls = 0

    def send(self, message):
        self.child.stdin.write(json.dumps({"jsonrpc": "2.0", **message}).encode() + b"\n")
        self.child.stdin.flush()

    def rpc(self, method, params):
        self.request_id += 1
        self.send({"id": self.request_id, "method": method, "params": params})
        deadline = time.monotonic() + 80
        while time.monotonic() < deadline:
            while b"\n" in self.buffer:
                line, self.buffer = self.buffer.split(b"\n", 1)
                reply = json.loads(line)
                if reply.get("id") == self.request_id:
                    require("result" in reply, "bridge_rpc_rejected")
                    return reply["result"]
            ready, _, _ = select.select([self.child.stdout], [], [], max(0, deadline - time.monotonic()))
            if not ready:
                break
            chunk = os.read(self.child.stdout.fileno(), 65536)
            require(chunk, "bridge_disconnected")
            self.buffer += chunk
            require(len(self.buffer) < 1024 * 1024, "bridge_reply_too_large")
        raise BenchmarkError("bridge_reply_timeout")

    def connect(self):
        self.rpc("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                "clientInfo": {"name": "wos-editor-live", "version": "1.0"}})
        self.send({"method": "notifications/initialized"})
        return {tool["name"] for tool in self.rpc("tools/list", {})["tools"]}

    def call(self, name, **args):
        self.calls += 1
        result = self.rpc("tools/call", {"name": name, "arguments": args})
        content = result["content"]
        require(len(content) == 1 and content[0]["type"] == "text", "bridge_reply_invalid")
        body = json.loads(content[0]["text"])
        require(isinstance(body, dict), "bridge_reply_invalid")
        if result.get("isError"):
            value = body.get("code")
            raise BenchmarkError(code_of(value, "bridge_tool_rejected"))
        return body

    def close(self):
        self.child.stdin.close()
        try:
            try:
                self.child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.child.terminate()
                try:
                    self.child.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    self.child.kill()
                    self.child.wait(timeout=3)
        finally:
            self.child.stdout.close()


class Benchmark:
    def __init__(self, args, report):
        self.args = args
        self.report = report
        self.bridge = None
        self.client = None
        self.account_attempted = False
        self.account_acquired = False
        self.context = None
        self.bootstrap_attempted = False
        self.slot_ids = set()
        self.seat = None
        self.interrupted = False

    def check_signal(self):
        require(not self.interrupted, "interrupted_by_signal")

    def host(self, step, *args, expect, cleanup=False):
        if not cleanup:
            self.check_signal()
        before = time.monotonic()
        event = {"step": step}
        try:
            done = subprocess.run(
                [str(self.cli), "--repo-root", str(self.root), *map(str, args)],
                cwd=self.root, capture_output=True, text=True, timeout=180, start_new_session=True,
            )
            body = json.loads(done.stdout)
            event["exit"] = done.returncode
            require(isinstance(body, dict), "host_cli_reply_invalid")
            status = body.get("status")
            event["status"] = status if status in expect else "blocked"
            require(done.returncode == 0 and status in expect,
                    code_of(body.get("reason") or body.get("code") or body.get("error"), step + "_failed"))
            return body
        except Exception as error:
            event["code"] = code_of(error, step + "_failed")
            raise
        finally:
            event["ms"] = elapsed(before)
            self.report["stages"].append(event)

    def status(self, step="lock_status", cleanup=False):
        state = self.host(step, "lock", "Status", expect={"ok"}, cleanup=cleanup)
        require(state.get("adapter") == "macos-v1" and state.get("pendingTransaction") is False,
                "wos_lock_state_unverified")
        return state, state["sessions"][self.args.session]

    def prepare(self):
        self.root = self.args.wos_root.resolve(strict=True)
        self.cli = (self.root / "wos4-artifacts/scripts/wos4").resolve(strict=True)
        require(self.cli.is_relative_to(self.root) and os.access(self.cli, os.X_OK), "official_wos_cli_unavailable")
        task = self.args.task_dir
        task = (self.root / task).resolve(strict=True)
        tasks = self.root / "wos4-artifacts/tasks"
        require(task != tasks and task.is_relative_to(tasks), "wos_task_path_unverified")
        self.task = task.relative_to(self.root).as_posix()
        self.base = ("--task-path", self.task, "--session", self.args.session)

        # Use the same metadata scope, local account lookup and attestation as the official host.
        sys.dont_write_bytecode = True
        sys.path.insert(0, str(self.cli.parent))
        from wos4_automation.host_browser import require_chrome_closed
        from wos4_automation.host_nagi import NagiClient
        from wos4_automation.host_nagi_release import private_text
        from wos4_automation.host_preflight import session_scoped_page_meta
        from wos4_automation.host_runtime import Settings, read_json

        self.client_type = NagiClient
        self.host("release_gate", "lint", "nagi-release", expect={"pass"})
        settings = Settings(self.root)
        self.developer = settings.identity["display_name"]
        self.owner = self.developer + "_test-ai"
        self.owner_args = ("--owner", self.owner)
        self.account_args = ("--owner", self.developer)
        self.account = settings.sessions[self.args.session]["account"]

        meta = read_json(task / "AU-META.json")
        if self.args.editor == "front":
            meta = session_scoped_page_meta(meta, task, self.args.session)
            section = "macNagiPageAssembly"
            prefix = "page-sprite:"
            self.grouped_tool = "nagi_workflow_wos_frontend_editor_run"
            tools = {"wos_page_create", "observe_pages", self.grouped_tool}
        else:
            section = "macNagiBackendEditorProbe"
            prefix = "backend-function:"
            self.grouped_tool = "nagi_workflow_wos_backend_editor_inspect"
            tools = {"list_frames", "wos_inspect_editor", "observe_pages", self.grouped_tool}
        self.target = meta[section]["resource"]
        if self.args.editor == "front":
            spec = meta["macPageCreate"]
            pages = [page for page in meta["externalContract"]["pages"] if page.get("id") == spec["pageId"]]
            require(len(pages) == 1 and pages[0].get("resource") == self.target
                    and pages[0].get("production") is False and pages[0].get("platformId") and pages[0].get("guid"),
                    "front_existing_fixture_unregistered")
        else:
            creation = meta["macNagiCustomCalculationCreate"]
            require(creation.get("production") is False and creation.get("resource") == self.target,
                    "back_existing_fixture_unregistered")
        require(isinstance(self.target, str) and self.target.startswith(prefix) and "\n" not in self.target
                and (self.args.target is None or self.args.target == self.target), "registered_editor_target_mismatch")

        state, row = self.status("verify_free_session")
        account = state["account_locks"][self.account]
        require(row["account"] == self.account and account["state"] == "unlocked"
                and not row["execution_context"] and not row.get("nagi_slot_id") and not row.get("nagi_bootstrap")
                and state["foreground_lock"].get("session") != self.args.session
                and self.target not in state["object_locks"]
                and not any(lock.get("session") == self.args.session for lock in state["object_locks"].values()),
                "requested_session_or_target_in_use")
        require_chrome_closed(settings, self.args.session, row)
        self.client = NagiClient()
        selector = json.loads(private_text(self.client.data_directory / "wos-login.json"))["username_selector"]
        require(isinstance(selector, str) and 0 < len(selector) <= 512, "login_selector_unverified")
        self.login_selector = selector
        self.bridge = Bridge(self.client.data_directory, self.root)
        require(tools <= self.bridge.connect(), "required_workflow_tools_unavailable")

    @property
    def who(self):
        return (*self.owner_args, "--context-id", self.context["context_id"])

    @property
    def lease(self):
        return (*self.base, *self.who, "--lease-id", self.context["lease_id"], "--generation", self.context["generation"])

    def owned(self, state, row):
        lock = state["account_locks"][self.account]
        resource = {"state": "locked", "session": self.args.session, "task": self.task, "owner": self.developer}
        context = row["execution_context"]
        return row["account"] == self.account and all(lock.get(key) == value for key, value in resource.items()) and (
            context == self.context if self.context is not None else not context
        )

    def open(self):
        self.check_signal()
        self.account_attempted = True
        self.host("acquire_account", "lock", "AcquireAccount", *self.base, *self.account_args, "--account", self.account, expect={"acquired"})
        self.account_acquired = True
        state, row = self.status("verify_new_account")
        require(self.owned(state, row), "fresh_account_ownership_unverified")
        self.check_signal()
        reply = self.host("acquire_context", "lock", "AcquireMainContext", *self.base, *self.owner_args, expect={"acquired"})
        self.context = reply["execution_context"]
        require(self.context["owner"] == self.owner and self.context["state"] == "active"
                and self.context["kind"] == "main" and self.context.get("lease_id") and self.context.get("context_id"),
                "new_context_unverified")
        self.check_signal()
        self.bootstrap_attempted = True
        self.seat = self.host("open_test_seat", "browser", "start-nagi", *self.lease, expect={"bound"})
        self.page = {key: self.seat[key] for key in ("slot_id", "page_id")}
        self.slot_ids.add(self.page["slot_id"])
        self.claim = self.page | {key: self.context[key] for key in ("owner", "context_id", "lease_id", "generation")} | {
            "session": self.args.session, "task_path": self.task,
        }
        ids = ("--nagi-slot-id", self.page["slot_id"], "--nagi-page-id", self.page["page_id"])

        deadline = time.monotonic() + 18
        while time.monotonic() < deadline:
            self.check_signal()
            query = self.page | {"dom": {"selector": self.login_selector, "max_text": 0, "max_controls": 0}}
            observed = self.client.call("observe_pages", queries=[query])
            if observed["pages"][0].get("document") is not None:
                break
            time.sleep(.3)
        else:
            raise BenchmarkError("login_form_not_ready")
        self.host("login_preflight", "preflight", "--wos4", "--scope", "login", "--intent", "Operate",
                  "--browser-provider", "nagi", *self.lease, *ids, "--nagi-selector", self.login_selector, expect={"pass"})
        self.check_signal()
        login = self.client.call("wos_login", timeout=35, **self.claim)
        require(login.get("status") in {"desktop_observed", "receipt_confirmed"}, "wos_login_unconfirmed")
        self.report["login_status"] = login["status"]
        self.host("lock_editor", "lock", "AcquireObject", *self.base, *self.who, "--resource", self.target, expect={"acquired"})
        route = ("--browser-provider", "nagi", *self.lease, *ids)
        self.host("modeling", "navigate-desktop", *route, "--target", "modeling", expect={"passed"})
        if self.args.editor == "front":
            commands = ("page-create", *route, "--page-create-target", self.target)
            prepared = self.host("locate_registered_page", *commands, "--mode", "prepare", expect={"passed"})
            require(prepared.get("phase") in {"listed", "opened"}, "front_existing_page_not_found")
            if prepared["phase"] == "listed":
                opened = self.host("open_registered_page", *commands, "--mode", "reopen", expect={"passed"})
                require(opened.get("phase") == "reopened", "front_editor_open_unconfirmed")
        else:
            self.host("open_registered_calculation", "navigate-desktop", *route, "--target", "editor-probe",
                      "--editor-target", self.target, "--editor-mode", "open", expect={"passed"})

    def observe(self, frame, selector, max_text=0):
        query = self.page | {"frame_id": frame, "dom": {"selector": selector, "max_text": max_text, "max_controls": 0}}
        item, = self.bridge.call("observe_pages", queries=[query])["pages"]
        require(item["status"] == "observed" and item["document"] is not None, "legacy_editor_dom_unverified")
        return item["document"]["text"]

    def read(self, grouped):
        bridge = self.bridge
        if self.args.editor == "front":
            if grouped:
                reply = bridge.call(self.grouped_tool, **self.claim, assembly_target=self.target, action="inspect")
                require(reply["status"] == "ready", "grouped_front_editor_unverified")
                identity = reply["object"]
                palette = reply["available_types"]
                self.report["grouped_facts"] = {
                    "component_count": reply["component_count"],
                    "catalog_state": palette["state"],
                    "catalog_type_count": len(palette["types"]),
                    "catalog_items_returned": len(palette["items"]),
                    "catalog_items_truncated": palette["truncated"],
                }
            else:
                reply = bridge.call("wos_page_create", **self.claim, create_target=self.target, action="inspect")
                require(reply["status"] == "opened", "legacy_front_editor_unverified")
                self.observe(reply["frame_id"], "#page_edit_view_area")
                identity = reply
            fields = (identity["page_guid"], str(identity["platform_id"]), reply["frame_id"])
        elif grouped:
            reply = bridge.call(self.grouped_tool, **self.claim, editor_target=self.target, query={"method": "onCreate"})
            require(reply["status"] == "verified" and reply["active_method"] == "onCreate" and reply["source"],
                    "grouped_back_editor_unverified")
            fields = (reply["active_method"], reply["frame_id"], reply["source"]["sha256"], reply["source"]["utf8_bytes"])
        else:
            frames = bridge.call("list_frames", **self.page)["frames"]
            candidates = [row["id"] for row in frames if urlsplit(row.get("url", "")).path == "/worker-space/index.html"]
            require(len(candidates) == 1, "legacy_worker_frame_not_unique")
            frame = candidates[0]
            reply = bridge.call("wos_inspect_editor", **self.claim, editor_target=self.target, editor={"frame_id": frame})
            method = self.observe(frame, ".model-function-list-item:is(.active,.is-active) .model-function-list-item-text", 180)
            require(reply["status"] == "verified" and reply["frame_id"] == frame
                    and reply["object_id"] == method.strip() == "onCreate", "legacy_active_method_unverified")
            fields = (reply["object_id"], frame, reply["sha256"], reply["utf8_bytes"])
        require(all(value is not None and value != "" for value in fields), "editor_comparison_facts_missing")
        return fields

    def measure(self):
        modes = ("legacy", "grouped")
        expected = None
        for run in range(self.args.warmup + self.args.samples):
            row = {"run": run - self.args.warmup + 1}
            order = modes if run % 2 == 0 else tuple(reversed(modes))
            for mode in order:
                self.check_signal()
                start = time.monotonic()
                calls = self.bridge.calls
                identity = self.read(grouped=mode == "grouped")
                calls = self.bridge.calls - calls
                row[mode] = {"ms": elapsed(start), "calls": calls}
                expected_calls = 1 if mode == "grouped" else 2 if self.args.editor == "front" else 3
                require(calls == expected_calls, "unexpected_tool_count")
                if expected is None:
                    expected = identity
                require(identity == expected, "editor_read_parity_failed")
            if run >= self.args.warmup:
                self.report["pairs"].append(row | {"parity": True, "order": list(order)})
        for mode in modes:
            times = sorted(row[mode]["ms"] for row in self.report["pairs"])
            self.report["summary"][mode] = {
                "calls": self.report["pairs"][0][mode]["calls"],
                "median_ms": round(statistics.median(times), 3),
                "p95_ms": times[(95 * len(times) + 99) // 100 - 1],
            }

    def close_bound_seat(self, row):
        slot_id, page_id = row["nagi_slot_id"], row["nagi_page_id"]
        self.slot_ids.add(slot_id)
        client = self.client_type()

        def visible():
            return [slot for slot in client.call("list_slots")["slots"] if slot.get("slot_id") == slot_id]

        matching = visible()
        if matching:
            require(len(matching) == 1, "cleanup_slot_identity_unverified")
            slot = matching[0]
            roots = [page.get("page_id") for page in slot["pages"] if page.get("opener_id") is None]
            profile = slot.get("profile_id", "")
            require(slot.get("platform") == "wos" and slot.get("controller") == "codex" and roots == [page_id]
                    and re.fullmatch(r"wos-bootstrap-[a-f0-9]{32}", profile), "cleanup_slot_identity_unverified")
            if self.seat and slot_id == self.seat["slot_id"]:
                require(page_id == self.seat["page_id"] and profile == self.seat["profile_id"],
                        "cleanup_slot_binding_changed")
            try:
                client.call("stop_slot", timeout=30, slot_id=slot_id)
            except Exception:
                # A timed-out dispatch may already have completed. Reconcile by inventory.
                require(not visible(), "cleanup_slot_stop_unconfirmed")
            require(not visible(), "cleanup_slot_still_active")
        self.host("unbind_test_seat", "browser", "unbind-nagi", *self.lease,
                  "--slot-id", slot_id, "--page-id", page_id, expect={"unbound"}, cleanup=True)

    def verify_cleanup(self):
        state, row = self.status("verify_cleanup", cleanup=True)
        lock = state["account_locks"][self.account]
        clear = {
            "account_unlocked": lock["state"] == "unlocked",
            "context_absent": not row["execution_context"],
            "binding_absent": not row.get("nagi_slot_id") and not row.get("nagi_bootstrap"),
            "object_locks_absent": not any(item.get("session") == self.args.session
                                           for item in state["object_locks"].values()),
            "test_seats_absent": not self.slot_ids or not any(
                slot.get("slot_id") in self.slot_ids for slot in self.client_type().call("list_slots")["slots"]),
        }
        self.report["cleanup"].update(clear)
        require(all(clear.values()), "cleanup_resources_still_active")

    def cleanup(self):
        result = self.report["cleanup"]
        errors = result["errors"]
        if self.bridge:
            try:
                self.bridge.close()
            except Exception:
                errors.append("bridge_cleanup_failed")
        if not self.account_attempted:
            result["status"] = "blocked" if errors else "not_needed"
            return
        try:
            if self.account_acquired:
                state, row = self.status("verify_cleanup_ownership", cleanup=True)
                require(self.owned(state, row), "cleanup_ownership_changed")
                if row.get("nagi_bootstrap"):
                    require(self.bootstrap_attempted and self.context, "cleanup_bootstrap_not_owned")
                    self.host("recover_test_bootstrap", "browser", "recover-nagi-bootstrap", *self.lease,
                              expect={"recovered"}, cleanup=True)
                    state, row = self.status("verify_bootstrap_recovery", cleanup=True)
                    require(self.owned(state, row), "cleanup_ownership_changed")
                if row.get("nagi_slot_id"):
                    require(self.bootstrap_attempted and self.context, "cleanup_binding_not_owned")
                    self.close_bound_seat(row)
                state, row = self.status("verify_object_cleanup_ownership", cleanup=True)
                require(self.owned(state, row), "cleanup_ownership_changed")
                locked = state["object_locks"].get(self.target)
                if locked and self.context and locked.get("context_id") == self.context["context_id"]:
                    expected = {"session": self.args.session, "owner": self.owner, "task": self.task}
                    require(all(locked.get(key) == value for key, value in expected.items()), "cleanup_object_not_owned")
                    self.host("release_test_object", "lock", "ReleaseObject", *self.base, *self.who,
                              "--resource", self.target, expect={"released"}, cleanup=True)
                state, row = self.status("verify_account_cleanup_ownership", cleanup=True)
                require(self.owned(state, row), "cleanup_ownership_changed")
                require(not row.get("nagi_slot_id") and not row.get("nagi_bootstrap")
                        and not any(lock.get("session") == self.args.session for lock in state["object_locks"].values()),
                        "cleanup_account_still_in_use")
                self.host("release_test_account", "lock", "ReleaseAccount", *self.base, *self.account_args,
                          expect={"released"}, cleanup=True)
        except Exception as error:
            errors.append(code_of(error, "resource_cleanup_failed"))
        try:
            self.verify_cleanup()
        except Exception as error:
            errors.append(code_of(error, "cleanup_verification_failed"))
        result["status"] = "blocked" if errors else "verified"


def main():
    parser = argparse.ArgumentParser(
        description="Compare read-only editor tools in a fresh official WOS test lease. Existing fixture only.",
        epilog="JSON schema v1 emits status, timed legacy/grouped pairs, summary and cleanup verification. "
               "No argument or reply payloads, task identifiers, source or page content enter the report.",
    )
    parser.add_argument("--wos-root", type=Path, required=True, help="WOS repository with its official wos4 host CLI")
    parser.add_argument("--task-dir", type=Path, required=True, help="registered task directory, absolute or WOS-relative")
    parser.add_argument("--session", required=True, help="specific free WOS session for this run")
    parser.add_argument("--editor", choices=("front", "back"), required=True)
    parser.add_argument("--target", help="expected registered target, otherwise read from scoped task metadata")
    parser.add_argument("--samples", type=int, default=5, help="measured legacy/grouped pairs (default: 5)")
    parser.add_argument("--warmup", type=int, default=1, help="untimed pairs before measurement (default: 1)")
    parser.add_argument("--output", type=Path, help="optional new JSON evidence file; with no argument, use stdout")
    args = parser.parse_args()
    if sys.version_info < (3, 11):
        parser.error("Python 3.11 or newer is required by the official WOS host modules")
    if not 1 <= args.samples <= 100 or not 0 <= args.warmup <= 20:
        parser.error("--samples must be 1–100 and --warmup must be 0–20")
    if args.output and args.output.exists():
        parser.error("--output must be a new file")
    report = {
        "schema_version": 1, "status": "blocked", "started_at": datetime.now(timezone.utc).isoformat(),
        "editor": args.editor, "environment": "installed_nagi_workflow_stdio",
        "sample_count": args.samples, "warmup_pairs": args.warmup, "stages": [], "pairs": [], "summary": {},
        "cleanup": {"status": "not_needed", "errors": []},
    }
    run = Benchmark(args, report)

    def interrupt(_signal, _frame):
        # Let an in-flight host command finish before reconciling its effects.
        run.interrupted = True

    for received in (signal.SIGINT, signal.SIGTERM):
        signal.signal(received, interrupt)
    try:
        run.prepare()
        run.open()
        run.measure()
        run.check_signal()
        report["status"] = "passed"
    except Exception as error:
        report["code"] = code_of(error, "benchmark_failed")
    finally:
        run.cleanup()
    if report["cleanup"]["status"] == "blocked":
        report["status"] = "blocked"
        report.setdefault("code", "cleanup_unverified")
    report["finished_at"] = datetime.now(timezone.utc).isoformat()
    evidence = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        try:
            with args.output.open("x", encoding="utf-8") as stream:
                stream.write(evidence)
        except OSError:
            print(evidence, end="")
            print("Unable to save benchmark evidence to --output.", file=sys.stderr)
            return 1
    else:
        print(evidence, end="")
    return 0 if report["status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
