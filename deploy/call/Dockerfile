FROM node:22-alpine
WORKDIR /app
COPY call-service.js call-server.js session-state.js speech-guard.js package.json ./
COPY web/call-app.html web/call-app.css web/call-app.js ./web/
ENV PORT=3460 CALL_HISTORY_FILE=/data/calls.json
CMD ["node", "call-server.js"]
