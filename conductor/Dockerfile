# Conductor: serves the CodeBlitz shell, runs the judge (Playwright) and records sessions.
FROM node:24-bookworm-slim AS shell
WORKDIR /shell
COPY shell/package.json shell/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY shell/ ./
RUN npx vite build

FROM node:24-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app/conductor
COPY conductor/package.json conductor/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 && npx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/*
COPY conductor/src ./src
COPY tasks /app/tasks
COPY templates /app/templates
COPY --from=shell /shell/dist ./public
RUN mkdir -p /ws/backend /ws/frontend /runtime/logs /runtime/control /data \
 && chown -R node:node /ws /runtime /data
USER node
ENV PORT=8080 \
    WORKSPACES_DIR=/ws \
    RUNTIME_DIR=/runtime \
    DATA_DIR=/data \
    TASKS_DIR=/app/tasks \
    TEMPLATES_DIR=/app/templates \
    PUBLIC_DIR=/app/conductor/public \
    SNIPPETS_DIR=/snippets
EXPOSE 8080
CMD ["node", "src/server.ts"]
