"""QM cells for MCP at scale (internal-task-a plan, "Arms" 1 and 3), on internal-task-b's FrontierQm (scripts/frontier-harbor/agents.py,
handoffs/internal-task-a/qm-harness.md, "internal-task-b: MCP servers"). QM runs exactly as FrontierQm runs it; this class only adds the
cell's MCP servers and the one core setting that lets core reach them.

- Each server Harbor hands the class (task.toml [environment] mcp_servers, written by materialize.ts) is registered with
  PUT /v1/admin/mcp-servers/<id> through qm-call.mjs admin, after qm_harbor.admin_calls and before QM's sandbox is
  created, with QM's shipped defaults: body {name, url, auth: "none"}, so approval stays "annotations", catalog off,
  credentialScope shared, readOnly false, enabled true, and validate unset (core probes tools/list before it saves the
  server, as it ships). The catalog host needs no token, so no bearer placeholder is needed.
- QM registers only http(s) servers, and its core runs in its own container. A stdio server (the gbrain arm's logging
  relay, materialize.ts relayCommand) is served to it by stdio-http-bridge.ts, started in the task container at agent
  setup, one port per server from BRIDGE_PORT, on the task container's own address (core shares its network namespace,
  and QM never allows loopback). So the relay, gbrain and the relay's log stay where every other harness has them.
- QM's id rule (2 to 40 characters, lowercase letters, digits and hyphens, starting with a letter) is applied by
  qm_server_id; the name -> id mapping is recorded under mcp_cell.server_ids, and the server's own name is its display name.
- Core reaches only public addresses unless an origin is listed in PRIVATE_NETWORK_ALLOWED_ORIGINS (QM's
  docs/mcp-connectors.md). The class lists exactly the servers' origins (the catalog host, http://catalog:8080, plus the
  bridge's for a stdio server) by extending core's environment dict (qm_harbor.core_env) on its way into the 0600 env
  file core is started with.
- Every registration's HTTP status goes into install_checks.qm_admin as "mcp_server:<id>" (with the tool names for
  gbrain); a non-2xx stops the trial at setup (HE-QM-002, as FrontierQm's own admin calls do), so it is an infra_error.
- After the turn, before FrontierQm removes core, the session transcript (GET /v1/admin/sessions/<id>) is read into memory
  and, when it is a JSON object, saved as /logs/agent/qm-session.json (never through a symlink the agent left there;
  write_new), the record search-effort.ts reads for QM's tool_search and mcp_call calls.
- Approval stops are results, not INFRA (Amendment 7). Under approval "annotations" QM holds a call to a tool annotated
  destructive and ends the turn pending_approval (or ok, when the model went on), with the held call in the reply's
  pendingApprovals: command "<server id>_<tool> <arguments as canonical JSON>", cut at 500 characters and with secrets
  redacted (withToolApprovalGate, src/agent/agent-tools/wrappers.ts; the reply is built from stored approval rows,
  src/api/app-helpers.ts, which keep no call input). So held_calls takes each held call's label from pendingApprovals and
  its arguments from the session transcript's ToolCall item for that call (body.blocked "needs_approval",
  body.wire.argumentsJson, the model's own arguments as QM recorded them). A call whose arguments cannot be read there, or
  differ from the approval card's, or hold a value the harness redacts, is kept with held_error set and is never right. A
  label that starts with a registered "<server id>_" but names no tool that server listed is kept the same way (fail
  closed), and any other held command goes under "other".
- The turn reply and the session transcript are held in memory (the copies under /logs/agent are for people), and the held
  calls never pass through the agent's container: after every QM process and bridge has stopped, the harness writes them
  with docker cp into the catalog sidecar's held-call volume (HELD_DIR), which the trial container mounts read-only at
  /he-qm-held. grade.py, in QM cells only, reads them from there, and a missing or unreadable file is INFRA (HE-MCP-002).
- A pending_approval turn ends normally, and is scored, whenever QM held at least one command, catalog or not, instead of
  failing HE-QM-003.

gbrain cells (plan "Arms" 3, decision E): QM has no gbrain installer, so its forced surfaces (full, starter, verbs) are the
gbrain arm's tasks (listing-map.ts --gbrain, --gbrain-cells), whose relay is one more MCP server, registered the same way.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

import agents as mcp_agents
import qm_harbor as qm
from harbor.agents.capabilities import AgentCapabilities

FrontierQm = mcp_agents._fa.FrontierQm

QM_ID = re.compile(r"^[a-z][a-z0-9-]{1,39}$")
ORIGINS_ENV = "PRIVATE_NETWORK_ALLOWED_ORIGINS"
SANDBOX_CREATE = qm.sandbox_create()
GBRAIN_SERVER = "gbrain"
BRIDGE = Path(__file__).resolve().parent / "stdio-http-bridge.ts"
BRIDGE_DIR = "/tmp/frontier-qm-bridge"
BRIDGE_PORT = 58090
HELD_DIR = "/srv/held"


def qm_server_id(name: str, taken: set[str]) -> str:
    """A QM server id for a server name: lowercase, every run of other characters a hyphen, a leading "s-" when it would
    not start with a letter, cut to 40, "-mcp" after a one-letter name, and a -2, -3, ... suffix when two names map to
    one id."""
    base = re.sub(r"-+", "-", re.sub(r"[^a-z0-9-]", "-", name.lower())).strip("-")
    if not base[:1].isalpha():
        base = "s-" + base if base else "server"
    base = base[:40].rstrip("-")
    if len(base) < 2:
        base += "-mcp"
    sid, n = base, 2
    while sid in taken:
        suffix = f"-{n}"
        sid = base[: 40 - len(suffix)].rstrip("-") + suffix
        n += 1
    if not QM_ID.fullmatch(sid):
        raise ValueError(f"HE-MCP-030 cannot map MCP server name {name!r} to a QM server id ({sid!r})")
    taken.add(sid)
    return sid


def server_ids(servers: list[Any]) -> dict[str, str]:
    taken: set[str] = set()
    return {s.name: qm_server_id(s.name, taken) for s in servers}


def origin(url: str) -> str:
    u = urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ValueError(f"HE-MCP-030 QM registers only http(s) MCP servers, not {url}")
    if u.username or u.password or u.query or u.fragment:
        raise ValueError(f"HE-MCP-030 QM refuses an MCP url with credentials, a query or a fragment: {url}")
    return f"{u.scheme}://{u.hostname}:{u.port or (443 if u.scheme == 'https' else 80)}"


def bridge_ports(servers: list[Any]) -> dict[str, int]:
    """The bridge port of each stdio server, in Harbor's order. SSE is refused: QM's client speaks streamable HTTP."""
    stdio = []
    for s in servers:
        if s.transport == "sse":
            raise ValueError(f"HE-MCP-030 QM registers streamable HTTP MCP servers; {s.name} is sse")
        if s.transport == "stdio":
            stdio.append(s.name)
    return {name: BRIDGE_PORT + i for i, name in enumerate(stdio)}


def endpoints(servers: list[Any], bridged: dict[str, str]) -> dict[str, str]:
    """Each server's URL as QM registers it: its own for streamable HTTP, the bridge's for stdio."""
    bridge_ports(servers)
    out = {s.name: s.url if s.transport == "streamable-http" else bridged.get(s.name) for s in servers}
    for name, url in out.items():
        if not url:
            raise ValueError(f"HE-MCP-030 the stdio server {name} has no bridge URL yet")
        origin(url)
    return out


def registrations(servers: list[Any], bridged: dict[str, str]) -> list[dict[str, Any]]:
    """The admin calls that register the servers, in Harbor's order, each with QM's shipped defaults."""
    ids, urls = server_ids(servers), endpoints(servers, bridged)
    return [{"name": f"mcp_server:{ids[s.name]}", "method": "PUT", "path": f"/v1/admin/mcp-servers/{ids[s.name]}", "body": {"name": s.name, "url": urls[s.name], "auth": "none"}} for s in servers]


def allowed_origins(servers: list[Any], bridged: dict[str, str]) -> str:
    return ",".join(sorted({origin(u) for u in endpoints(servers, bridged).values()}))


def bridge_command(server: Any, host: str, port: int) -> str:
    """Start stdio-http-bridge.ts for one stdio server in the task container on host:port, detached, and wait for its
    /healthz. host is the task container's own address: QM core shares the container's network namespace, but QM never
    allows a loopback origin in PRIVATE_NETWORK_ALLOWED_ORIGINS (src/util/network.ts), and a wildcard bind is refused."""
    log = f"/logs/agent/bridge-{re.sub(r'[^A-Za-z0-9_.-]', '-', server.name)}.log"
    child = " ".join(shlex.quote(a) for a in [server.command, *server.args])
    probe = f"bun -e 'fetch(\"http://{host}:{port}/healthz\").then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))'"
    return (f"setsid nohup bun {BRIDGE_DIR}/bridge.ts --host {host} --port {port} -- {child} > {log} 2>&1 < /dev/null & echo $! >> {BRIDGE_DIR}/pids; "
            f"for i in $(seq 50); do {probe} && break; sleep 0.2; done; {probe}")


def write_new(path: str | Path, text: str) -> None:
    """Writes a file under /logs/agent afresh. The agent's container can write that directory, so whatever it left at the
    path, a file or a symlink, is removed and never followed, and a path that reappears in between fails the write."""
    path = Path(path)
    path.unlink(missing_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644), "w") as f:
        f.write(text)


def write_held(logs_dir: str | Path, held: dict[str, Any]) -> None:
    write_new(Path(logs_dir) / "held-calls.json", json.dumps(held, indent=1) + "\n")


def held_items(session: Any) -> dict[str, list[dict[str, Any]]] | None:
    """The session transcript's held ToolCall items (body.blocked "needs_approval"), by QM tool label, in transcript order;
    None when the transcript is not a JSON object with an items list."""
    items = session.get("items") if isinstance(session, dict) else None
    if not isinstance(items, list):
        return None
    out: dict[str, list[dict[str, Any]]] = {}
    for it in items:
        if not isinstance(it, dict) or it.get("kind") != "ToolCall":
            continue
        body = it.get("body")
        if isinstance(body, dict) and body.get("blocked") == "needs_approval":
            out.setdefault(str(it.get("tool")), []).append(body)
    return out


def held_arguments(body: dict[str, Any], label: str, secrets: list[str]) -> tuple[Any, str | None]:
    """One held ToolCall item's arguments, or why they cannot be graded. Its argumentsJson is the model's call as sent:
    the tool's own arguments for an inline call, or mcp_call's {server, tool, args}, whose args QM passes on to the held
    tool (src/agent/agent-tools/mcp.ts)."""
    wire = body.get("wire") if isinstance(body.get("wire"), dict) else {}
    raw = wire.get("argumentsJson")
    if not isinstance(raw, str):
        return None, "the held ToolCall item has no argumentsJson"
    if any(s and s in raw for s in secrets):
        return None, "the arguments hold a value the harness redacts"
    try:
        args = json.loads(raw)
    except json.JSONDecodeError:
        return None, "argumentsJson is not JSON (cut off)"
    if isinstance(args, dict) and wire.get("name") == "mcp_call":
        named = re.sub(r"[^a-zA-Z0-9_-]", "_", f"{args['server']}_{args.get('tool')}") if isinstance(args.get("server"), str) else args.get("tool")
        if named != label:
            return None, f"the held mcp_call names {named!r}, not {label!r}"
        args = args.get("args", {})
    if not isinstance(args, dict):
        return None, "the held call's arguments are not a JSON object"
    return args, None


def pair_card(queue: list[tuple[Any, str | None]], card: str) -> tuple[Any, str | None]:
    """Takes the held item that answers one approval card from queue (that label's unused items, in transcript order).
    QM lists cards in stored-row order, not call order, so a card that is whole JSON takes the first item whose arguments
    equal it; a cut card (QM cuts at 500 characters) takes the oldest item. A whole card no readable item matches takes the
    oldest unreadable item, with its error; with none, it is a held_error: the card was redacted, or the calls do not line up."""
    if not queue:
        return None, "no held ToolCall item for this call in the session transcript"
    try:
        shown = json.loads(card) if card else {}
    except json.JSONDecodeError:
        return queue.pop(0)
    for k, (args, error) in enumerate(queue):
        if error is None and args == shown:
            return queue.pop(k)
    for k, (args, error) in enumerate(queue):
        if error is not None:
            return queue.pop(k)
    return None, "no held ToolCall item has the approval card's arguments (redacted or changed)"


def held_calls(turn_body: Any, session: Any, names_by_id: dict[str, str], tools_by_id: dict[str, list[str]],
               secrets: list[str] | None = None) -> dict[str, Any]:
    """The calls QM held for approval in one turn: catalog calls as {server, tool, arguments, approval_pending, reason,
    held_error}, with arguments from the session transcript (held_arguments, pair_card), any other held command under
    "other", and pending, the number of held commands."""
    qm_name = {re.sub(r"[^a-zA-Z0-9_-]", "_", f"{sid}_{t}"): (names_by_id[sid], t) for sid, ts in tools_by_id.items() for t in ts}
    prefixes = sorted(names_by_id, key=len, reverse=True)
    items = held_items(session)
    queues = {label: [held_arguments(b, label, secrets or []) for b in bodies] for label, bodies in (items or {}).items()}
    pending = turn_body.get("pendingApprovals") if isinstance(turn_body, dict) else None
    pending = pending if isinstance(pending, list) else []
    out: dict[str, Any] = {"calls": [], "other": [], "pending": len(pending)}
    for pa in pending:
        pa = pa if isinstance(pa, dict) else {}
        command = str(pa.get("command") or "")
        label, _, card = command.partition(" ")
        if label in qm_name:
            server, tool = qm_name[label]
            args, error = pair_card(queues.setdefault(label, []), card) if items is not None else (None, "the session transcript could not be read")
        elif sid := next((p for p in prefixes if label.startswith(p + "_")), None):
            server, tool, args, error = names_by_id[sid], label[len(sid) + 1:], None, f"the held label {label!r} names no tool {sid} listed"
        else:
            out["other"].append({"command": command[:500], "reason": pa.get("reason")})
            continue
        out["calls"].append({"server": server, "tool": tool, "arguments": args, "approval_pending": True, "reason": pa.get("reason"), "held_error": error})
    return out


class McpQm(mcp_agents._McpCell, FrontierQm):
    VARIANT = "qm"
    capabilities = AgentCapabilities(**{**FrontierQm.capabilities.model_dump(), "mcp_servers": True})

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        self._mcp_registered = False
        self._mcp_tools: dict[str, list[str]] = {}
        self._bridged: dict[str, str] = {}
        self._qm_turn: dict[str, Any] | None = None
        self._qm_turn_sent = False
        self._qm_held: dict[str, Any] | None = None
        super().__init__(*args, **kwargs)
        bridge_ports(self.mcp_servers)

    def core_env(self, env: dict[str, str]) -> dict[str, str]:
        """qm_harbor.core_env's dict for this trial, plus the servers' origins (after the proxy's, on a custom provider)."""
        if not self.mcp_servers:
            return env
        return {**env, ORIGINS_ENV: ",".join(o for o in (env.get(ORIGINS_ENV), allowed_origins(self.mcp_servers, self._bridged)) if o)}

    async def _frontier_after_install(self, environment: Any) -> None:
        await self._mcp_ready(environment)
        ports = bridge_ports(self.mcp_servers)
        if ports:
            res = await environment.exec(command="python3 -c 'import socket; print(socket.gethostbyname(socket.gethostname()))'")
            ip = (res.stdout or "").strip()
            if res.return_code != 0 or not re.fullmatch(r"\d+\.\d+\.\d+\.\d+", ip) or ip.startswith("127."):
                raise RuntimeError(f"HE-QM-004 cannot read the task container's own address for the stdio bridge: {(res.stdout or '')[-200:]} {(res.stderr or '')[-200:]}")
            await environment.exec(command=f"rm -rf {BRIDGE_DIR} && mkdir -p {BRIDGE_DIR}")
            await self._upload_config_text(environment, content=BRIDGE.read_text(), remote_path=f"{BRIDGE_DIR}/bridge.ts", filename="bridge.ts")
            for s in self.mcp_servers:
                if s.name not in ports:
                    continue
                res = await environment.exec(command=bridge_command(s, ip, ports[s.name]))
                if res.return_code != 0:
                    raise RuntimeError(f"HE-QM-004 the stdio bridge for {s.name} did not answer on port {ports[s.name]} (/logs/agent/bridge-{s.name}.log)")
                self._bridged[s.name] = f"http://{ip}:{ports[s.name]}/mcp"
            self._frontier_checks["qm_bridged"] = dict(self._bridged)
        await super()._frontier_after_install(environment)

    async def _docker(self, *args: str, stdin: bytes | None = None, timeout: float = 300, env: Any = None) -> tuple[int, str, str]:
        if args[:1] == ("run",) and qm.images(self.QM_COMMIT)[0] in args and "--env-file" in args:
            envf = Path(args[args.index("--env-file") + 1])
            core = dict(line.split("=", 1) for line in envf.read_text().splitlines() if line)
            envf.write_text(qm.env_file(self.core_env(core)))
        return await super()._docker(*args, stdin=stdin, timeout=timeout, env=env)

    async def _qm_call(self, *args: str, body: Any = None, timeout: float = 300) -> dict[str, Any]:
        if args == ("admin", SANDBOX_CREATE["method"], SANDBOX_CREATE["path"]) and body == SANDBOX_CREATE["body"] and not self._mcp_registered:
            self._mcp_registered = True
            await self._mcp_register()
        if args[:1] == ("turn",):
            self._qm_turn_sent = True
        out = await super()._qm_call(*args, body=body, timeout=timeout)
        if args[:1] == ("turn",):
            self._qm_turn = out
        return out

    async def _mcp_register(self) -> None:
        admin = self._frontier_checks.setdefault("qm_admin", {})
        for call in registrations(self.mcp_servers, self._bridged):
            out = await super()._qm_call("admin", call["method"], call["path"], body=call["body"], timeout=300)
            reply = out.get("body") if isinstance(out.get("body"), dict) else {}
            tools = reply.get("tools") if isinstance(reply.get("tools"), list) else None
            ok = out.get("http") in (200, 201)
            self._mcp_tools[call["path"].rsplit("/", 1)[1]] = [str(t) for t in tools or []]
            admin[call["name"]] = {"http": out.get("http"), "tools": len(tools) if tools is not None else None,
                                   **({"tool_names": tools} if call["body"]["name"] == GBRAIN_SERVER else {}),
                                   **({} if ok else {"error": json.dumps(reply)[-400:]})}
            if not ok:
                raise RuntimeError(f"HE-QM-002 QM refused the {call['name']} admin call: {json.dumps(out)[-400:]}")

    async def run(self, instruction: str, environment: Any, context: Any) -> None:
        try:
            await super().run(instruction, environment, context)
        except RuntimeError as e:
            held = self._frontier_checks.get("qm_held_calls") or {}
            if not (str(e).startswith("HE-QM-003") and held.get("turn_status") == "pending_approval" and held.get("pending")):
                raise

    def _turn_body(self) -> Any:
        return self._qm_turn.get("body") if isinstance(self._qm_turn, dict) else None

    async def _qm_stop(self, environment: Any) -> None:
        try:
            session = await self._qm_session()
            body = self._turn_body()
            if self._qm_turn_sent and self._qm_turn is None:
                self._qm_held = {"calls": [], "other": [], "pending": 0, "no_reply": True}
            if self._qm_turn is not None:
                self._qm_held = held_calls(body, session, {sid: name for name, sid in server_ids(self.mcp_servers).items()}, self._mcp_tools, self._qm_secrets)
                self._frontier_checks["qm_held_calls"] = {"turn_status": body.get("status") if isinstance(body, dict) else None, "pending": self._qm_held["pending"],
                                                          "calls": len(self._qm_held["calls"]), "held_error_calls": sum(1 for c in self._qm_held["calls"] if c["held_error"]),
                                                          "other": len(self._qm_held["other"])}
        finally:
            try:
                await super()._qm_stop(environment)
            finally:
                try:
                    if self._bridged:
                        await environment.exec(command=f'[ -f {BRIDGE_DIR}/pids ] && kill $(cat {BRIDGE_DIR}/pids) 2>/dev/null; true', timeout_sec=60)
                finally:
                    await self._held_to_grader(environment)

    async def _qm_session(self) -> dict[str, Any] | None:
        body = self._turn_body()
        if not self._qm_core or body is None:
            return None
        sid = body.get("sessionId") if isinstance(body, dict) else None
        if not sid:
            return None
        out = await super()._qm_call("admin", "GET", f"/v1/admin/sessions/{sid}?scope={quote(qm.SANDBOX_SCOPE)}&limit=50000", timeout=120)
        session = out.get("body") if out.get("http") == 200 and isinstance(out.get("body"), dict) else None
        self._frontier_checks["qm_session"] = {"http": out.get("http"), "id": sid, "object": session is not None}
        if session is not None:
            try:
                write_new(Path(self.logs_dir) / "qm-session.json", qm.redact(json.dumps(session, indent=1), self._qm_secrets) + "\n")
            except OSError as e:
                self._frontier_checks["qm_session"]["file_error"] = f"{type(e).__name__}: {str(e)[:200]}"
        return session

    async def _held_to_grader(self, environment: Any) -> None:
        """After the turn, with every QM process and bridge stopped: the graded copy of the held calls into the catalog
        sidecar's held-call volume by docker cp, from memory, so it never passes through the trial container (any failure
        leaves it missing, which grade.py counts as INFRA); then a copy under /logs/agent for people, whose failure is only
        recorded. A turn sent with no reply (the agent timeout cancelled it) hands over an empty list, so the trial is
        scored from the host log like any other harness's timed-out trial."""
        if self._qm_held is None:
            return
        check = self._frontier_checks.setdefault("qm_held_handoff", {})
        try:
            from harbor.environments.docker.docker import _sanitize_docker_compose_project_name

            project = _sanitize_docker_compose_project_name(environment.session_id)
            code, out, err = await self._docker("ps", "-q", "--filter", f"label=com.docker.compose.project={project}", "--filter", "label=com.docker.compose.service=catalog", timeout=60)
            ids = out.split()
            if code != 0 or len(ids) != 1:
                check["error"] = f"found {len(ids)} running catalog containers for compose project {project} (want 1): {err.strip()[-300:]}"
                return
            with tempfile.TemporaryDirectory(prefix="he-qm-held-") as d:
                src = Path(d) / "held-calls.json"
                src.write_text(json.dumps(self._qm_held, indent=1) + "\n")
                src.chmod(0o644)
                code, _, err = await self._docker("cp", str(src), f"{ids[0]}:{HELD_DIR}/held-calls.json", timeout=60)
            check.update({"container": ids[0][:12], "exit": code, **({"error": err.strip()[-300:]} if code else {})})
        except Exception as e:  # noqa: BLE001
            check["error"] = f"{type(e).__name__}: {str(e)[:300]}"
        finally:
            try:
                write_held(self.logs_dir, self._qm_held)
            except OSError as e:
                check["file_error"] = f"{type(e).__name__}: {str(e)[:200]}"

    def _write_settings(self) -> None:
        """In an MCP cell core's origin list also holds the MCP servers' origins, so qm_harbor's custom-provider line, which
        says the proxy's origin is the only one, is replaced by one that says so."""
        super()._write_settings()
        if not self.mcp_servers:
            return
        path = Path(self.logs_dir) / "harness_settings.json"
        settings = json.loads(path.read_text())
        settings["differences_from_pin"] = [(f"{ORIGINS_ENV} in core's environment lists the proxy's origin and the MCP servers' origins (mcp_cell.{ORIGINS_ENV}), so QM accepts the custom provider's private-network base URL and reaches the MCP servers"
                                             if d == qm.ORIGINS_LINE else d) for d in settings.get("differences_from_pin", [])]
        path.write_text(json.dumps(settings, indent=2) + "\n")

    def _mcp_record(self) -> dict[str, Any]:
        ports = bridge_ports(self.mcp_servers)
        return {**super()._mcp_record(), "server_ids": server_ids(self.mcp_servers),
                ORIGINS_ENV: allowed_origins(self.mcp_servers, self._bridged) if self.mcp_servers and len(self._bridged) == len(ports) else None,
                "bridged": dict(self._bridged) if ports else None,
                "registration": "PUT /v1/admin/mcp-servers/<id> {name, url, auth: none} after qm_harbor.admin_calls, before sandbox_create; approval, catalog, credentialScope, readOnly, enabled and validate left to QM's defaults",
                "differences_from_shipped": [f"{ORIGINS_ENV} lists the MCP servers' origins (QM ships it empty), the documented way to reach a server on a private network"]
                + ([f"stdio servers ({', '.join(ports)}) are served to QM over streamable HTTP by scripts/mcp-at-scale/stdio-http-bridge.ts in the task container (QM registers only http(s) servers); server-initiated messages such as tools/list_changed are not delivered"] if ports else [])}


# Variant name -> (class, harness in scripts/frontier-harbor/pin.json, default cell model), as agents.py VARIANTS.
VARIANTS: dict[str, tuple[type, str, str]] = {
    "qm": (McpQm, "qm", "anthropic/claude-opus-5-5"),
}


if __name__ == "__main__":
    print(json.dumps({k: {"import_path": f"agents_qm:{c.__name__}", "harness": h, "model": m, "version": str(mcp_agents.fs.PIN["harnesses"][h]["version"])} for k, (c, h, m) in VARIANTS.items()}, indent=1))
