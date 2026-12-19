# Container preparation only. Build/run and licensed-font PDF acceptance remain required.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
COPY server ./server
RUN npm run build

FROM node:24-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv curl ca-certificates \
    chromium fonts-noto-cjk libreoffice-calc libreoffice-writer \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl --fail --silent --show-error https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && printf '%s\n' 'deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main' > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends postgresql-client-17 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/pdf/requirements.txt /tmp/pdf-requirements.txt
RUN python3 -m venv /opt/quote-python \
    && /opt/quote-python/bin/pip install --no-cache-dir -r /tmp/pdf-requirements.txt \
    && rm /tmp/pdf-requirements.txt
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY server ./server
# Preserve the runtime import closure if quote/asset validation gains adjacent shared TS helpers.
COPY src ./src
COPY ops ./ops
RUN mkdir -p /app/output/pdf/generated /app/config /app/chat-media \
    && chmod 700 /app/config /app/chat-media \
    && chown -R node:node /app/output /app/config /app/chat-media /app/server/private \
    && chmod 700 /app/server/private \
    && chmod 600 /app/server/private/gemini-config.json
ENV NODE_ENV=production QUOTE_PYTHON=/opt/quote-python/bin/python3 QUOTE_PDF_ROOT=/app/output/pdf/generated QUOTE_PG_BIN=/usr/lib/postgresql/17/bin QUOTE_CHROME_NO_SANDBOX=1
USER node
EXPOSE 3000
ENTRYPOINT ["node", "ops/container-entry.mjs"]
CMD ["api"]
