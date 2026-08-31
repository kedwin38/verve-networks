# ISP OS Network Gateway Agent — runs on the ISP LAN
FROM node:22-slim

WORKDIR /app
COPY . .
RUN npm install --omit=dev || true

ENV CONTROL_PLANE_URL=http://localhost:3000
ENV AGENT_STATE_DIR=/data
ENV AGENT_POLL_MS=3000
ENV AGENT_TELEMETRY_MS=60000

VOLUME /data
# No inbound ports — the agent is strictly outbound-only.
CMD ["node", "--experimental-strip-types", "src/index.ts"]
