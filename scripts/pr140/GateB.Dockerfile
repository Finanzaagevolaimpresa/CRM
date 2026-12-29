# Build only on top of the verified C image of this same run. No dependency resolution.
ARG QUALIFIED_BASE
FROM ${QUALIFIED_BASE}
ARG SOURCE_COMMIT
ARG SOURCE_TREE
ARG DDL_SHA
WORKDIR /app
COPY --chown=nextjs:nodejs ops/wordpress-intake/wp19/ /app/ops/wordpress-intake/wp19/
# Keep the deployed CLI address, but deny all ordinary launches including docker exec.
COPY --chown=nextjs:nodejs src/lib/lead-projection.ts /app/src/lib/lead-projection.ts
RUN set -eu; \
    test -f scripts/vnx01-lead-intake-consumer.ts; \
    printf '%s\n' "process.stderr.write('WP19_ORDINARY_INTAKE_HELD'); process.exitCode = 78;" > scripts/vnx01-lead-intake-consumer.ts; \
    f=ops/wordpress-intake/wp19/20261228180000_wp19_finite_recovery; \
    test "$(sha256sum "$f/migration.sql" | cut -d' ' -f1)" = "$DDL_SHA"; \
    test "$(find prisma/migrations -name migration.sql | wc -l)" = 79; \
    cat ops/wordpress-intake/wp19/admission.prisma >> prisma/schema.prisma; \
    cp -r "$f" prisma/migrations/; \
    CHECKPOINT_DISABLE=1 PRISMA_GENERATE_SKIP_AUTOINSTALL=1 node node_modules/prisma/build/index.js generate --schema prisma/schema.prisma
LABEL org.opencontainers.image.revision=${SOURCE_COMMIT} \
      it.finanzaagevolaimpresa.source-tree=${SOURCE_TREE} \
      it.finanzaagevolaimpresa.wp19-sql=${DDL_SHA} \
      it.finanzaagevolaimpresa.wp19-mode="candidate"
USER nextjs
