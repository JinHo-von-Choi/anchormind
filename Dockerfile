FROM rust:1.97-alpine AS native-build

RUN apk add --no-cache build-base git
WORKDIR /build
COPY native/ ./
RUN cargo build --locked --release

FROM node:26-alpine AS runtime

WORKDIR /app

# 로그, 보고서, 모델 캐시는 /data 볼륨에 쓴다. 컨테이너를 다시 만들어도 남는다.
ENV LOG_DIR=/data/logs \
    MEMENTO_REPORT_DIR=/data/reports \
    MEMENTO_MODEL_CACHE_DIR=/data/models
RUN mkdir -p /data && chown node:node /app /data

USER node

COPY --chown=node:node package*.json ./
RUN npm ci --omit=dev

COPY --chown=node:node . .

VOLUME ["/data"]
EXPOSE 57332

# alpine 이미지에는 curl이 없어서 node로 /health/ready(주 DB 응답 여부)를 확인한다.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||57332)+'/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "server.js"]

FROM runtime AS native
COPY --from=native-build --chown=node:node /build/target/release/libanchormind_tokenizers.so /app/native/tokenizers.node

# 로컬 임베딩, 내장 재순위화, 내장 NLI용 이미지. onnxruntime-node가 glibc 바이너리만 제공해서 Debian 기반으로 만든다.
FROM node:26-bookworm-slim AS local-models

WORKDIR /app

ENV LOG_DIR=/data/logs \
    MEMENTO_REPORT_DIR=/data/reports \
    MEMENTO_MODEL_CACHE_DIR=/data/models
RUN mkdir -p /data && chown node:node /app /data

USER node

COPY --chown=node:node package*.json ./
# @huggingface/transformers는 선택 peer이면서 devDependencies에도 있어서, 이 선언이 남아 있으면 npm이 설치하지 않는다.
# 이 단계의 package.json에서만 두 선언을 지우고 받는다. 원본 package.json은 아래 COPY가 다시 덮는다.
RUN npm ci --omit=dev \
 && TRANSFORMERS_VERSION="$(node -p "require('./package.json').peerDependencies['@huggingface/transformers']")" \
 && npm pkg delete devDependencies peerDependencies peerDependenciesMeta \
 && npm install --no-save --omit=dev "@huggingface/transformers@${TRANSFORMERS_VERSION}"

COPY --chown=node:node . .

VOLUME ["/data"]
EXPOSE 57332

# 첫 기동 때 모델을 받는 시간을 고려해 start-period를 길게 둔다.
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||57332)+'/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "server.js"]

FROM runtime AS standard
