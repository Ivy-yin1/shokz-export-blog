FROM node:20-alpine

RUN apk add --no-cache openssl

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json* ./

# 构建依赖 devDependencies（Vite / @react-router/dev）；生产运行时再 prune
RUN npm ci

COPY . .

RUN npm run build && npm prune --omit=dev

EXPOSE 3000

CMD ["npm", "run", "docker-start"]
