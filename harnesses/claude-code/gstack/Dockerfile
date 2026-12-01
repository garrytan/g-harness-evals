# review-proven-bugs overlay for Claude Code (internal-task, WP2): harness-eval/claude-code:rpb-<pin8>, FROM the counted
# harness-eval/claude-code:dev image. It adds what a developer's machine with gstack's default Claude install has:
# - Bun (gstack's default release) at /opt/bun, for gstack's helpers and hooks;
# - bubblewrap, so Codex's sandbox can start (run the container with --security-opt seccomp=unconfined,
#   apparmor=unconfined and systempaths=unconfined, which bubblewrap needs to make a user namespace and mount proc);
# - the Codex CLI at the rig's Codex pin (the same version as the Codex overlay, newer than harnesses/codex/pin.json),
#   the binary /review's second-model reader runs;
# - the pinned gstack checkout at /opt/gstack, built once here so the per-trial setup takes seconds.
# The counted adapter is kept as adapter.real.sh and the wrapper (adapter.sh beside this file) runs first.
#
#   docker build -f harnesses/claude-code/gstack/Dockerfile -t harness-eval/claude-code:rpb-72eb8c3b harnesses
#   docker build -f harnesses/claude-code/gstack/Dockerfile --build-arg GSTACK_COMMIT=none -t harness-eval/claude-code:rpb-none harnesses
#
# GSTACK_COMMIT=none builds the plain arm's image: the same image with no gstack checkout, so the two arms differ only by
# gstack. GSTACK_COMMIT is fetched by sha and the build fails when HEAD is not that commit.
# GSTACK_COMMIT is gstack stable v1.105.4.0 (tag object e3b4296e9b9fd38c1ae213055eba24761e67c293, 2026-11-30).
ARG GSTACK_COMMIT=72eb8c3bb551ef44829173d2a48682c998e66b4e
# GSTACK_REF is a label only (org.harness-eval.gstack.ref and the build log line), never the install source: the build
# fetches GSTACK_COMMIT by sha and fails unless HEAD is that commit, and nothing at run time reads the stable branch.
ARG GSTACK_REF=stable
ARG BUN_VERSION=1.4.4
ARG CODEX_VERSION=0.172.0
ARG CODEX_BIN_SHA256=ad83b94c093f0cdd8176a6bc8005a461bdf23a759863e157d40f562b8a9d664d
FROM harness-eval/claude-code:dev
ARG GSTACK_COMMIT
ARG GSTACK_REF
ARG BUN_VERSION
ARG CODEX_VERSION
ARG CODEX_BIN_SHA256
USER root
ENV BUN_INSTALL=/opt/bun PATH="/opt/bun/bin:${PATH}" GSTACK_DIR=/opt/gstack GSTACK_IMAGE_COMMIT=${GSTACK_COMMIT}
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap unzip && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}" && bun --version
RUN npm install -g --no-audit --no-fund "@openai/codex@${CODEX_VERSION}" \
    && bin="$(find "$(npm root -g)/@openai" -path '*codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex' -type f | head -1)" \
    && test -n "$bin" && echo "${CODEX_BIN_SHA256}  $bin" | sha256sum -c - \
    && test "$(codex --version)" = "codex-cli ${CODEX_VERSION}" && npm cache clean --force
RUN if [ "${GSTACK_COMMIT}" = none ]; then \
      echo "gstack: none (GSTACK_COMMIT=none)" && rm -rf /opt/bun/install/cache && chmod -R a+rwX /opt/bun; \
    else \
      git init -q /opt/gstack && cd /opt/gstack \
      && git remote add origin https://github.com/garrytan/gstack \
      && git fetch --depth 1 origin "${GSTACK_COMMIT}" && git checkout -q FETCH_HEAD \
      && test "$(git rev-parse HEAD)" = "${GSTACK_COMMIT}" \
      && echo "gstack checkout $(git rev-parse HEAD) version $(cat VERSION) (${GSTACK_REF})" \
      && bun install --frozen-lockfile && git config --system --add safe.directory /opt/gstack \
      && mkdir -p /tmp/gstack-scratch/claude \
      && HOME=/tmp/gstack-scratch CLAUDE_CONFIG_DIR=/tmp/gstack-scratch/claude ./setup --host claude --no-browser \
      && rm -rf /tmp/gstack-scratch /opt/bun/install/cache && chmod -R a+rwX /opt/gstack /opt/bun; \
    fi
COPY _gstack/wrapper-lib.sh /opt/harness/gstack/wrapper-lib.sh
COPY _gstack/review-rig-lib.sh /opt/harness/gstack/review-rig-lib.sh
RUN mv /opt/harness/adapter.sh /opt/harness/adapter.real.sh
COPY claude-code/gstack/adapter.sh /opt/harness/adapter.sh
RUN chmod 0555 /opt/harness/adapter.sh /opt/harness/adapter.real.sh /opt/harness/gstack/wrapper-lib.sh /opt/harness/gstack/review-rig-lib.sh
LABEL org.harness-eval.gstack.commit="${GSTACK_COMMIT}" org.harness-eval.gstack.ref="${GSTACK_REF}" org.harness-eval.gstack.overlay="claude-code" org.harness-eval.gstack.start_hook="off" org.harness-eval.rpb.second-model="codex-cli ${CODEX_VERSION}"
