# syntax=docker/dockerfile:1

# Local Runner: the existing runner process plus the VPN Gate/network tools.
FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates \
      iproute2 \
      iptables \
      microsocks \
      openvpn \
      openssh-client \
      procps \
      sudo \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY packages ./packages
COPY src ./src
COPY scripts/runner.mts ./scripts/runner.mts
COPY scripts/runner-probe.mts ./scripts/runner-probe.mts
COPY docker/runner-entrypoint.sh /usr/local/bin/tuxpool-runner-entrypoint.sh
RUN chmod 755 /usr/local/bin/tuxpool-runner-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/tuxpool-runner-entrypoint.sh"]
CMD ["node", "--import", "tsx", "scripts/runner.mts"]
