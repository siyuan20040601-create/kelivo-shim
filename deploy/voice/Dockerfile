FROM node:22-alpine AS build
WORKDIR /app/deploy/voice
COPY deploy/voice/package.json deploy/voice/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web/voice-app.js web/voice-call-control.js web/voice-captions.js web/voice-visualizer.js web/voice-recording.js web/voice-recording-view.js /app/web/
COPY voice-english.js /app/voice-english.js
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/deploy/voice/node_modules /app/deploy/voice/node_modules
COPY --from=build /app/web/voice-app.bundle.js /app/web/voice-app.bundle.js
COPY deploy/voice/server.js deploy/voice/configure.js /app/deploy/voice/
COPY call-control.js voice-service.js voice-bridge.js voice-english.js call-service.js session-state.js speech-guard.js package.json ./
COPY web/voice-app.html web/voice-app.css ./web/
ENV PORT=3460 CALL_HISTORY_FILE=/data/voice-calls.json
CMD ["node", "deploy/voice/server.js"]

