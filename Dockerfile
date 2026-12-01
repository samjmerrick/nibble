FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
# The Claude command line tool does the AI imports (see README, "Imports and AI").
RUN npm install -g --no-audit --no-fund @anthropic-ai/claude-code
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts
COPY server/ server/
COPY public/ public/
USER node
HEALTHCHECK --interval=10s --timeout=5s --retries=6 --start-period=10s CMD node -e "fetch('http://127.0.0.1:8000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/main.js"]
