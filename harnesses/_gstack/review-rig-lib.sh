#!/usr/bin/env bash
# Shared by the review-proven-bugs overlay wrappers (harnesses/claude-code/gstack/adapter.sh and
# harnesses/codex/gstack/adapter.sh; internal-task, WP2). Sourced after wrapper-lib.sh, never run. It sets up what a developer's
# machine with gstack installed has besides gstack itself, the same way in every arm of a cell, so the arms differ only by
# gstack:
#   rr_second_model_codex   the Codex CLI configured at the metering proxy's openai route and logged in with the trial
#                           token (codex login --with-api-key), the model left to gstack: /review's second-model reader on
#                           the Claude Code host
#   rr_second_model_claude  Claude Code's user settings pointed at the proxy's anthropic route, the trial token read by
#                           apiKeyHelper from a 0600 file: /review's second-model reader on the Codex host (Codex hides
#                           variables named like keys from its shell, so an environment variable would never reach it)
#   rr_first_run_answers    gstack's one-time first-run questions answered as scripts/canary/gstack/arm.json answers them
#                           (canary preregistration, amendment 9): a headless skill stops at an unanswered question
#   rr_preflight            writes $HE_LOG_DIR/rr-preflight.json: whether any gstack checkout, state, skill or Capy drive is
#                           present before the first model request (CREW.md, "Clean no-gstack and no-brain arms")
#   rr_handoff_and_record   runs the counted adapter (instead of exec) and then writes $HE_LOG_DIR/gstack-head-end.txt, the
#                           gstack checkout's HEAD when the session ended (none on a plain image), so session.ts can refuse
#                           a session whose gstack moved off the image's pinned commit (a session the outer timeout killed
#                           first has no record and keeps its timeout, noted end_head: unverifiable)
# gstack cannot move itself during a session: its only self-updater (bin/gstack-session-update, a SessionStart hook the rig
# never registers) runs only with auto_upgrade=true, gstack-update-check only reads the remote and is off with
# update_check=false, both set below, and the container's only network is the run's internal docker network (session.ts
# refuses any other), so a /gstack-upgrade the model ran could not reach github.com.
# The trial token is the per-trial dummy the proxy binds to the slot, never a provider key.

rr_proxy_url() { local base=${HE_MODEL_BASE_URL%/}; printf '%s/%s' "${base%/*}" "$1"; }

rr_second_model_codex() {
  local home=${CODEX_HOME:-$HOME/.codex}
  mkdir -p "$home"
  cat > "$home/config.toml" <<EOF
model_provider = "he-proxy"
web_search = "disabled"
check_for_update_on_startup = false

[model_providers.he-proxy]
name = "harness-evals metering proxy"
base_url = "$(rr_proxy_url openai)/v1"
wire_api = "responses"
requires_openai_auth = true
supports_websockets = false

[model_providers.he-proxy.capabilities]
remote_compaction = "unsupported"
external_web_access = false

[tools]
web_search = false

[features]
plugins = false

[analytics]
enabled = false

[feedback]
enabled = false

[otel]
exporter = "none"
EOF
  printf '%s' "$HE_MODEL_API_KEY" | CODEX_HOME="$home" codex login --with-api-key > "$HE_LOG_DIR/codex-login.log" 2>&1 || wrap_fail "codex login --with-api-key failed (codex-login.log)"
  wrap_log "second model: $(codex --version) at $(rr_proxy_url openai), CODEX_HOME=$home, logged in with the trial token, model left to gstack"
}

rr_second_model_claude() {
  local dir=$HOME/.claude key=$HOME/.rr/anthropic-token
  mkdir -p "$dir" "${key%/*}"
  ( umask 077 && printf '%s' "$HE_MODEL_API_KEY" > "$key" )
  node - "$dir/settings.json" "$key" "$(rr_proxy_url anthropic)" <<'JS'
const fs = require("fs");
const [file, key, url] = process.argv.slice(2);
const s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
s.apiKeyHelper = "cat '" + key.replace(/'/g, "'\\''") + "'";
s.env = { ...(s.env ?? {}), ANTHROPIC_BASE_URL: url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" };
s.permissions = { ...(s.permissions ?? {}), deny: [...new Set([...(s.permissions?.deny ?? []), "WebSearch", "WebFetch"])] };
fs.writeFileSync(file, JSON.stringify(s, null, 2) + "\n");
JS
  wrap_log "second model: $(claude --version 2>/dev/null || echo 'claude missing') at $(rr_proxy_url anthropic), apiKeyHelper reads the trial token from a 0600 file, model left to Claude Code"
}

rr_first_run_answers() {
  local cfg="$GSTACK_DIR/bin/gstack-config" state=${GSTACK_STATE_ROOT:-$HOME/.gstack} kv m
  for kv in telemetry=off update_check=false auto_upgrade=false routing_declined=true; do
    "$cfg" set "${kv%%=*}" "${kv#*=}" >> "$GSTACK_WRAP_LOG" 2>&1 || wrap_fail "gstack-config set $kv failed"
  done
  mkdir -p "$state"
  for m in .completeness-intro-seen .telemetry-prompted .proactive-prompted; do : > "$state/$m"; done
  wrap_log "first-run answers: telemetry=off update_check=false auto_upgrade=false routing_declined=true, markers .completeness-intro-seen .telemetry-prompted .proactive-prompted (scripts/canary/gstack/arm.json; auto_upgrade=false pins the checkout, internal-task)"
}

rr_handoff_and_record() {
  local rc=0 end
  wrap_budget_left
  "$GSTACK_WRAP_REAL" "$@" || rc=$?
  if [ -d "$GSTACK_DIR" ]; then end=$(git -C "$GSTACK_DIR" rev-parse HEAD 2>/dev/null) || end=unreadable; else end=none; fi
  printf '%s\n' "$end" > "$HE_LOG_DIR/gstack-head-end.txt"
  wrap_log "gstack HEAD at the end of the session: $end"
  exit "$rc"
}

rr_preflight() {
  node - "$HE_LOG_DIR/rr-preflight.json" "$GSTACK_DIR" "$HOME" "${CODEX_HOME:-$HOME/.codex}" <<'JS'
const fs = require("fs"), path = require("path");
const [out, gstackDir, home, codexHome] = process.argv.slice(2);
const roots = [path.join(home, ".claude", "skills"), path.join(home, "claude", "skills"), path.join(home, ".agents", "skills"), path.join(codexHome, "skills")];
const gstackSkills = [];
for (const r of roots) {
  if (!fs.existsSync(r)) continue;
  for (const d of fs.readdirSync(r)) {
    const f = path.join(r, d, "SKILL.md");
    let text = "";
    try { text = fs.readFileSync(f, "utf8").slice(0, 4000); } catch {}
    if (/gstack/i.test(d) || /\(gstack\)/.test(text)) gstackSkills.push(path.join(r, d));
  }
}
const drive = ["<private drive>", path.join(home, ".capy", "drive")].filter((p) => fs.existsSync(p));
const rec = { gstack_checkout: fs.existsSync(gstackDir) ? gstackDir : null, gstack_state: fs.existsSync(path.join(home, ".gstack")), gstack_skills: [...new Set(gstackSkills)].sort(), capy_drive: drive,
  local_share_gstack: fs.existsSync(path.join(home, ".local", "share", "gstack")) };
rec.gstack_absent = !rec.gstack_checkout && !rec.gstack_state && !rec.gstack_skills.length && !rec.local_share_gstack;
fs.writeFileSync(out, JSON.stringify(rec, null, 2) + "\n");
console.log("preflight: gstack_absent=" + rec.gstack_absent + " skills=" + rec.gstack_skills.length + " capy_drive=" + (drive.length ? drive.join(",") : "none"));
JS
}
