# syntax=docker/dockerfile:1.7
# The Sharable API (Hono on Node) for ECS Fargate (spec §15.2). One image serves the API and runs migrations:
#   docker run … node dist/api/migrate.mjs   (and, in CodeBuild, node dist/api/build-runner.mjs)
# The platform's own TypeScript is bundled with esbuild; third-party packages are installed flat beside it.

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS build
RUN npm install -g pnpm@12.14.0
WORKDIR /src
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
	--mount=type=secret,id=npm_token,required=false \
	sh -ec 'if [ -f /run/secrets/npm_token ]; then pnpm config set --location global "//npm.pkg.github.com/:_authToken" "$(cat /run/secrets/npm_token)"; fi; \
	pnpm install --frozen-lockfile \
	&& pnpm bundle:api \
	&& pnpm --filter @sharablework/api deploy --prod --config.node-linker=hoisted /out \
	&& rm -rf /out/src && cp -r dist /out/dist \
	&& rm -f /root/.config/pnpm/rc /root/.npmrc'

FROM node:${NODE_VERSION}-bookworm-slim
ENV NODE_ENV=production \
	PORT=8080 \
	NODE_EXTRA_CA_CERTS=/app/certs/rds-global-bundle.pem
WORKDIR /app
# Aurora connections verify the server certificate (sslmode=verify-full) against the RDS certificate bundle.
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/certs/rds-global-bundle.pem
RUN chmod 755 /app/certs
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/api/main.mjs"]
