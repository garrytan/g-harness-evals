# QM core for the always-on-engineer week run (week.ts, internal-task), built the way QM's own deploy/core/Dockerfile builds it
# at the week pin's QM commit (yc-software/qm main at launch). harnesses/qm/Dockerfile stays as it is, since earlier runs
# pin its sha256, and builds the base; this layer adds the core files QM main copies and that file does not (db/,
# apps-seed/ and cli/src/frontmatter.ts at 1153455c). The check stage stops the build when QM's Dockerfile at the commit
# copies any path into the core image beyond the list below, so a newer main cannot lose a file without notice.
#
#   docker build --build-arg QM_SRC=harness-eval/qm-src:<commit12> --build-arg QM_BASE=harness-eval/qm-base:<commit12> \
#       -t harness-eval/qm:<commit12> -f scripts/frontier-harbor/qm-week.Dockerfile scripts/frontier-harbor
ARG QM_SRC
ARG QM_BASE
FROM ${QM_SRC} AS check
RUN cd /src \
    && awk '/^FROM /{n++} /^COPY / && $2 !~ /^--from=/ {print n "\t" substr($0, 6)}' deploy/core/Dockerfile > /tmp/copies \
    && last=$(grep -c '^FROM ' deploy/core/Dockerfile) \
    && grep "^$last	" /tmp/copies | cut -f2 > /tmp/final \
    && printf '%s\n' \
       'package.json package-lock.json ./' \
       'src ./src' \
       'db ./db' \
       'cli/src/canonical-json.ts cli/src/credential-paths.ts cli/src/frontmatter.ts cli/src/render-job-command.ts cli/src/render-source.ts cli/src/scope-storage-key.ts cli/src/tool-descriptor.ts cli/src/web-release.ts ./cli/src/' \
       'cli/templates/slack-manifest.json ./cli/templates/slack-manifest.json' \
       'skills-seed ./skills-seed' \
       'apps-seed ./apps-seed' \
       'plugins/onboarding ./plugins/onboarding' \
       'plugins/chassis ./plugins/chassis' \
       'plugins/auth/src ./plugins/auth/src' \
       'plugins/portal/src ./plugins/portal/src' \
       'desktop/assets/becalmed-off-halfway-rock.webp ./desktop/assets/becalmed-off-halfway-rock.webp' \
       'tsconfig.json ./' > /tmp/expected \
    && { diff /tmp/expected /tmp/final || { echo "QM's deploy/core/Dockerfile copies other core files than qm-week.Dockerfile knows" >&2; exit 1; }; }
FROM ${QM_BASE}
COPY --from=check /src/db /app/db
COPY --from=check /src/apps-seed /app/apps-seed
COPY --from=check /src/cli/src/frontmatter.ts /app/cli/src/frontmatter.ts
LABEL harness-eval.week-core-extra="db apps-seed cli/src/frontmatter.ts"
