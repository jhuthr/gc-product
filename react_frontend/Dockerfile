# Build context: the project root. npm workspaces span react_frontend/ and
# apps/*/react_frontend/, and the lockfile is at the root.
# One image for every environment: the built app calls the backend on the
# origin it was loaded from (src/App.tsx).
FROM node:22-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS build
WORKDIR /app

COPY . .
RUN npm ci && npm -w gc_product-frontend run build

FROM caddy:2.11.7-alpine@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f
# The stock binary carries cap_net_bind_service, which won't exec under
# cap_drop ALL with no-new-privileges; :8080 doesn't need it.
RUN setcap -r /usr/bin/caddy
COPY react_frontend/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/react_frontend/dist /srv/frontend
EXPOSE 8080
