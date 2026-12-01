#!/usr/bin/env bash
# review-proven-bugs overlay wrapper for the Claude Code adapter (internal-task, WP2). The image is
# harness-eval/claude-code:rpb-<pin8> (or :rpb-none for the plain arm), built by the Dockerfile beside this file. Before the
# first turn it:
# 1. makes ~/.claude and the counted adapter's CLAUDE_CONFIG_DIR ($HOME/claude) one directory, as on a machine with no
#    CLAUDE_CONFIG_DIR, because gstack's setup writes skills to ~/.claude/skills and hooks to $CLAUDE_CONFIG_DIR's
#    settings.json, and Claude Code reads both from CLAUDE_CONFIG_DIR;
# 2. seeds settings.json with the counted adapter's own seed (WebSearch and WebFetch denied), so gstack's setup merges its
#    hooks into it instead of writing a bare file;
# 3. configures /review's second-model reader, the Codex CLI, at the proxy's openai route (review-rig-lib.sh);
# 4. on a gstack image, runs gstack's default Claude install (`./setup --host claude --no-browser` from the pinned
#    checkout, which links ~/.claude/skills/gstack to it) and answers the one-time first-run questions;
# 5. records the clean-arm preflight, then runs the counted adapter (adapter.real.sh) with the remaining budget and records
#    gstack's HEAD when it ends (gstack-head-end.txt; session.ts refuses a session whose gstack moved off the pin).
# A failure before the first model request is exit 2 (harness_error).
set -euo pipefail
. /opt/harness/gstack/wrapper-lib.sh
. /opt/harness/gstack/review-rig-lib.sh

export HOME="$HE_SESSION_STATE_DIR"
config="$HOME/claude"
mkdir -p "$config" "$HOME/tmp"
ln -sfn claude "$HOME/.claude"
[ -e "$config/settings.json" ] || cp /opt/harness/config/settings.json "$config/settings.json"
rr_second_model_codex
wrap_runtime_check
if wrap_gstack_present; then
  wrap_log "claude-code overlay: gstack $(cat "$GSTACK_DIR/VERSION") at $(git -C "$GSTACK_DIR" rev-parse HEAD) bun $(bun --version)"
  CLAUDE_CONFIG_DIR="$config" "$GSTACK_DIR/setup" --host claude --no-browser > "$HE_LOG_DIR/gstack-setup.log" 2>&1 || wrap_setup_exit claude $?
  cat "$HE_LOG_DIR/gstack-setup.log" >> "$GSTACK_WRAP_LOG"
  wrap_setup_ready "$HE_LOG_DIR/gstack-setup.log" claude
  rr_first_run_answers
fi
wrap_log "$(rr_preflight)"
rr_handoff_and_record "$@"
