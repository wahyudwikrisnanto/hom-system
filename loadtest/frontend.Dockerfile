# Load-test build of gym-frontend: same stages as gym-frontend/Dockerfile, but the
# backend the Nitro /api/** proxy points at is a build arg, because nuxt.config.ts
# reads BACKEND_API_URL when it builds the route rules.
FROM node:22-slim AS build

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 build-essential git \
    && rm -rf /var/lib/apt/lists/*

COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --ignore-engines

COPY . .
# The checkout's .env (dev URLs, keys) must not leak into this build.
RUN rm -f .env

ARG BACKEND_API_URL
ENV BACKEND_API_URL=${BACKEND_API_URL} \
    APP_URL=http://lt-frontend:3000
RUN yarn build

FROM node:22-slim AS runner

WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0

COPY --from=build /app/.output ./.output

USER node
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
