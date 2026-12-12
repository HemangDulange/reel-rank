# syntax=docker/dockerfile:1
# Reel Rank web: static build served by nginx, /api proxied to the api service
FROM node:22-alpine AS build
WORKDIR /web
COPY web/package.json web/package-lock.json ./
# optional extra CA (only for networks that intercept TLS): docker build --secret id=extra_ca,src=ca.crt …
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --no-fund --no-audit
COPY web .
RUN npx vite build

FROM nginx:1.27-alpine
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /web/dist /usr/share/nginx/html
EXPOSE 80
