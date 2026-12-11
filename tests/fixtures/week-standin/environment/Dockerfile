# Stand-in window image: Debian glibc, Node for the harness CLIs, git, and an offline wheel cache for the tests. No repository.
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates jq procps ripgrep python3 python3-venv python3-pip \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/venv && /opt/venv/bin/pip download -q --dest /opt/wheelhouse "pytest==8.3.4" "freezegun==1.5.1" "flit_core>=3.2,<4" \
    && /opt/venv/bin/pip install -q --no-index --find-links /opt/wheelhouse pytest freezegun
ENV PATH=/opt/venv/bin:$PATH
