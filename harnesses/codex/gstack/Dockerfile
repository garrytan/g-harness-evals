# review-proven-bugs overlay for Codex (internal-task, WP2): harness-eval/codex:rpb-<pin8>, FROM the counted harness-eval/codex:dev
# image. It adds what a developer's machine with gstack's default Codex install has:
# - the Codex CLI at the rig's pin, CODEX_VERSION (newer than the counted image's harnesses/codex/pin.json, so gstack's
#   Codex hooks register; they need 0.170.0 or newer): installed over the counted image's CLI with its linux-x64 binary
#   sha256-checked, and /opt/harness/pin.json's version rewritten to it (rpb_codex_overlay records the counted pin), so the
#   counted adapter's own version check runs against the rig's pin. Plain, installed and told arms share it;
# - Bun (gstack's default release) at /opt/bun, for gstack's helpers;
# - the Claude Code CLI at the harness pin (harnesses/claude-code/pin.json) under /opt/claude-cli, the binary /review's
#   second-model reader runs on the Codex host (gstack's hosts/codex.ts routes outside review to Claude Code);
# - the pinned gstack checkout at /opt/gstack, built once here so the per-trial setup takes seconds.
# The counted adapter is kept as adapter.real.sh and the wrapper (adapter.sh beside this file) runs first.
#
#   docker build -f harnesses/codex/gstack/Dockerfile -t harness-eval/codex:rpb-72eb8c3b harnesses
#   docker build -f harnesses/codex/gstack/Dockerfile --build-arg GSTACK_COMMIT=none -t harness-eval/codex:rpb-none harnesses
#
# GSTACK_COMMIT=none builds the plain arm's image: the same image with no gstack checkout.
# GSTACK_COMMIT is gstack stable v1.105.4.0 (tag object e3b4296e9b9fd38c1ae213055eba24761e67c293, 2026-11-30).
ARG GSTACK_COMMIT=72eb8c3bb551ef44829173d2a48682c998e66b4e
# GSTACK_REF is a label only (org.harness-eval.gstack.ref and the build log line), never the install source: the build
# fetches GSTACK_COMMIT by sha and fails unless HEAD is that commit, and nothing at run time reads the stable branch.
ARG GSTACK_REF=stable
ARG BUN_VERSION=1.4.4
ARG CODEX_VERSION=0.172.0
ARG CODEX_BIN_SHA256=ad83b94c093f0cdd8176a6bc8005a461bdf23a759863e157d40f562b8a9d664d
ARG CLAUDE_CODE_VERSION=2.1.312
ARG CLAUDE_CODE_SHA256=4f4178ce41d83e23341ebfbaecdbcf8ea6bf7baea0690025abe49eeec3a5d01d
FROM harness-eval/codex:dev
ARG GSTACK_COMMIT
ARG GSTACK_REF
ARG BUN_VERSION
ARG CLAUDE_CODE_VERSION
ARG CLAUDE_CODE_SHA256
ARG CODEX_VERSION
ARG CODEX_BIN_SHA256
USER root
RUN counted="$(jq -r .version /opt/harness/pin.json)" \
    && npm install -g --no-audit --no-fund "@openai/codex@${CODEX_VERSION}" \
    && bin="$(find "$(npm root -g)/@openai" -path '*codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex' -type f | head -1)" \
    && test -n "$bin" && echo "${CODEX_BIN_SHA256}  $bin" | sha256sum -c - \
    && test "$(codex --version)" = "codex-cli ${CODEX_VERSION}" && npm cache clean --force \
    && jq --arg v "${CODEX_VERSION}" --arg c "$counted" --arg s "${CODEX_BIN_SHA256}" '.version = $v | .rpb_codex_overlay = {counted_pin: $c, version: $v, linux_x64_bin_sha256: $s, by: "harnesses/codex/gstack/Dockerfile"}' /opt/harness/pin.json > /tmp/pin.json \
    && mv /tmp/pin.json /opt/harness/pin.json && chmod 0444 /opt/harness/pin.json
ENV BUN_INSTALL=/opt/bun PATH="/opt/bun/bin:/opt/claude-cli/bin:${PATH}" GSTACK_DIR=/opt/gstack GSTACK_IMAGE_COMMIT=${GSTACK_COMMIT}
RUN curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}" && bun --version
RUN npm install -g --prefix /opt/claude-cli --allow-scripts=@anthropic-ai/claude-code "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    && npm cache clean --force \
    && test "$(/opt/claude-cli/bin/claude --version)" = "${CLAUDE_CODE_VERSION} (Claude Code)" \
    && echo "${CLAUDE_CODE_SHA256}  /opt/claude-cli/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe" | sha256sum -c - \
    && rm -rf /root/.claude /root/.claude.json
RUN if [ "${GSTACK_COMMIT}" = none ]; then \
      echo "gstack: none (GSTACK_COMMIT=none)" && rm -rf /opt/bun/install/cache && chmod -R a+rwX /opt/bun; \
    else \
      git init -q /opt/gstack && cd /opt/gstack \
      && git remote add origin https://github.com/garrytan/gstack \
      && git fetch --depth 1 origin "${GSTACK_COMMIT}" && git checkout -q FETCH_HEAD \
      && test "$(git rev-parse HEAD)" = "${GSTACK_COMMIT}" \
      && echo "gstack checkout $(git rev-parse HEAD) version $(cat VERSION) (${GSTACK_REF})" \
      && bun install --frozen-lockfile && git config --system --add safe.directory /opt/gstack \
      && mkdir -p /tmp/gstack-scratch/codex \
      && HOME=/tmp/gstack-scratch CODEX_HOME=/tmp/gstack-scratch/codex ./setup --host codex --no-browser \
      && rm -rf /tmp/gstack-scratch /opt/bun/install/cache && chmod -R a+rwX /opt/gstack /opt/bun; \
    fi
COPY _gstack/wrapper-lib.sh /opt/harness/gstack/wrapper-lib.sh
COPY _gstack/review-rig-lib.sh /opt/harness/gstack/review-rig-lib.sh
RUN mv /opt/harness/adapter.sh /opt/harness/adapter.real.sh
COPY codex/gstack/adapter.sh /opt/harness/adapter.sh
RUN chmod 0555 /opt/harness/adapter.sh /opt/harness/adapter.real.sh /opt/harness/gstack/wrapper-lib.sh /opt/harness/gstack/review-rig-lib.sh
LABEL org.harness-eval.gstack.commit="${GSTACK_COMMIT}" org.harness-eval.gstack.ref="${GSTACK_REF}" org.harness-eval.gstack.overlay="codex" org.harness-eval.gstack.start_hook="off" org.harness-eval.rpb.second-model="claude-code ${CLAUDE_CODE_VERSION}" org.harness-eval.rpb.codex="${CODEX_VERSION}"
