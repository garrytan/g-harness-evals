#!/usr/bin/env bash
# review-proven-bugs overlay wrapper for the Codex adapter (internal-task, WP2). The image is harness-eval/codex:rpb-<pin8> (or
# :rpb-none for the plain arm), built by the Dockerfile beside this file. Before the first turn it:
# 1. configures /review's second-model reader on this host, the Claude Code CLI, at the proxy's anthropic route
#    (review-rig-lib.sh);
# 2. on a gstack image, runs gstack's default Codex install (`./setup --host codex --no-browser` from the pinned checkout
#    with the counted adapter's CODEX_HOME, which puts the skills in $CODEX_HOME/skills) and answers the one-time
#    first-run questions. gstack's Codex hooks need Codex 0.170.0 or newer; the overlay's Codex (0.172.0) gets them
#    registered in $CODEX_HOME/hooks.json but not trusted, so `codex exec` skips them, as for any headless user;
# 3. records the clean-arm preflight, then runs the counted adapter (adapter.real.sh), which writes its own config.toml,
#    with the remaining budget, and records gstack's HEAD when it ends (gstack-head-end.txt; session.ts refuses a session
#    whose gstack moved off the pin).
# A failure before the first model request is exit 2 (harness_error).
set -euo pipefail
. /opt/harness/gstack/wrapper-lib.sh
. /opt/harness/gstack/review-rig-lib.sh

export HOME="$HE_SESSION_STATE_DIR" CODEX_HOME="$HE_SESSION_STATE_DIR/codex"
mkdir -p "$CODEX_HOME"
rr_second_model_claude
wrap_runtime_check
if wrap_gstack_present; then
  wrap_log "codex overlay: gstack $(cat "$GSTACK_DIR/VERSION") at $(git -C "$GSTACK_DIR" rev-parse HEAD) bun $(bun --version)"
  "$GSTACK_DIR/setup" --host codex --no-browser > "$HE_LOG_DIR/gstack-setup.log" 2>&1 || wrap_setup_exit codex $?
  cat "$HE_LOG_DIR/gstack-setup.log" >> "$GSTACK_WRAP_LOG"
  wrap_setup_ready "$HE_LOG_DIR/gstack-setup.log" codex
  rr_first_run_answers
fi
wrap_log "$(rr_preflight)"
rr_handoff_and_record "$@"
