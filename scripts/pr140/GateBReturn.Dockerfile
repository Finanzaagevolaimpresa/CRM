# No public server, processor, worker, scheduler or login in the conservative return.
ARG QUALIFIED_BASE
FROM ${QUALIFIED_BASE}
ARG SOURCE_COMMIT
ARG SOURCE_TREE
LABEL org.opencontainers.image.revision=${SOURCE_COMMIT} \
      it.finanzaagevolaimpresa.source-tree=${SOURCE_TREE} \
      it.finanzaagevolaimpresa.wp19-mode="conservative"
USER nextjs
ENTRYPOINT ["node","--import","tsx","/app/ops/wordpress-intake/wp19/private.mjs"]
CMD []
