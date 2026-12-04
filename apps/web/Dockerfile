# Built from the repository root: the web is the launcher's renderer (apps/launcher/src) with its own window.api.
FROM node:22-alpine AS build
WORKDIR /app
COPY apps/web/package.json apps/web/package-lock.json apps/web/
RUN cd apps/web && npm ci --no-audit --no-fund
COPY apps/launcher/src apps/launcher/src
COPY apps/web apps/web
# The launcher's files import react, zustand and three: they find the web's copies
RUN ln -s /app/apps/web/node_modules /app/apps/launcher/node_modules \
    && cd apps/web && npm run build

FROM caddy:2-alpine
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
EXPOSE 80
