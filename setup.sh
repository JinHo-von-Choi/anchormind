#!/usr/bin/env bash
# Memento MCP Setup

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; RESET='\033[0m'

info()    { echo -e "${CYAN}${BOLD}[setup]${RESET} $*"; }
success() { echo -e "${GREEN}${BOLD}[ok]${RESET} $*"; }
warn()    { echo -e "${YELLOW}${BOLD}[!]${RESET} $*"; }
error()   { echo -e "${RED}${BOLD}[x]${RESET} $*" >&2; }

ask() {
  local prompt="$1" default="${2:-}" var
  if [[ -n "$default" ]]; then
    read -rp "$(echo -e "${BOLD}${prompt}${RESET} [${default}]: ")" var
    echo "${var:-$default}"
  else
    read -rp "$(echo -e "${BOLD}${prompt}${RESET}: ")" var
    echo "$var"
  fi
}

ask_secret() {
  local prompt="$1" var
  read -rsp "$(echo -e "${BOLD}${prompt}${RESET}: ")" var
  echo
  echo "$var"
}

ask_yn() {
  local prompt="$1" default="${2:-y}" ans
  read -rp "$(echo -e "${BOLD}${prompt}${RESET} [${default}]: ")" ans
  ans="${ans:-$default}"
  [[ "$ans" =~ ^[Yy] ]]
}

echo
echo -e "${BOLD}------------------------------------------${RESET}"
echo -e "${BOLD}  Memento MCP -- Interactive Setup${RESET}"
echo -e "${BOLD}------------------------------------------${RESET}"
echo

# .env check
ENV_FILE=".env"

if [[ -f "$ENV_FILE" ]]; then
  warn ".env already exists."
  if ! ask_yn "Overwrite?" "n"; then
    info "Keeping existing .env. Exiting."
    exit 0
  fi
  cp "$ENV_FILE" "${ENV_FILE}.backup.$(date +%Y%m%d_%H%M%S)"
  success "Backed up existing .env."
fi

echo

# Server
info "Server"
PORT=$(ask "Port" "57332")
LOG_DIR=$(ask "Log directory" "/var/log/mcp")

MEMENTO_ACCESS_KEY=""
MEMENTO_AUTH_DISABLED=""

while true; do
  MEMENTO_ACCESS_KEY=$(ask_secret "Access key (MEMENTO_ACCESS_KEY, leave blank for dev mode)")
  if [[ -n "$MEMENTO_ACCESS_KEY" ]]; then
    break
  fi
  warn "MEMENTO_ACCESS_KEY is required from v2.7.0. Blank value causes server startup failure."
  if ask_yn "Disable authentication instead? (dev only -- sets MEMENTO_AUTH_DISABLED=true)" "n"; then
    MEMENTO_AUTH_DISABLED="true"
    break
  fi
  warn "Please enter a non-empty access key, or choose to disable authentication."
done

echo

# PostgreSQL
info "PostgreSQL"
PG_HOST=$(ask "Host" "localhost")
PG_PORT=$(ask "Port" "5432")
PG_DB=$(ask "Database name")
PG_USER=$(ask "User")
PG_PASSWORD=$(ask_secret "Password")

DATABASE_URL="postgresql://${PG_USER}:$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))" "$PG_PASSWORD")@${PG_HOST}:${PG_PORT}/${PG_DB}"

echo

# Redis
info "Redis"
if ask_yn "Enable Redis?" "y"; then
  REDIS_ENABLED="true"
  REDIS_HOST=$(ask "Host" "localhost")
  REDIS_PORT=$(ask "Port" "6379")
  REDIS_PASSWORD=$(ask_secret "Password (leave blank if none)")
  REDIS_DB=$(ask "DB index" "0")
else
  REDIS_ENABLED="false"
  REDIS_HOST="localhost"; REDIS_PORT="6379"; REDIS_PASSWORD=""; REDIS_DB="0"
fi

echo

# Embedding provider
info "Embedding Provider"
echo "  1) openai        (text-embedding-3-small, 1536 dims)"
echo "  2) gemini        (gemini-embedding-001, 3072 dims)"
echo "  3) ollama        (local, nomic-embed-text)"
echo "  4) localai       (local OpenAI-compatible)"
echo "  5) custom        (manual configuration)"
echo "  6) none          (disable semantic search)"
echo "  7) transformers  (local, no API key, ~150MB)"
EMBED_CHOICE=$(ask "Choice" "1")

EMBEDDING_PROVIDER=""; EMBEDDING_API_KEY=""; EMBEDDING_MODEL=""
EMBEDDING_DIMENSIONS=""; EMBEDDING_BASE_URL=""

case "$EMBED_CHOICE" in
  1)
    EMBEDDING_PROVIDER="openai"
    EMBEDDING_API_KEY=$(ask_secret "OpenAI API Key")
    EMBEDDING_MODEL=$(ask "Model" "text-embedding-3-small")
    EMBEDDING_DIMENSIONS=$(ask "Dimensions" "1536")
    ;;
  2)
    EMBEDDING_PROVIDER="gemini"
    EMBEDDING_API_KEY=$(ask_secret "Gemini API Key")
    EMBEDDING_MODEL=$(ask "Model" "gemini-embedding-001")
    EMBEDDING_DIMENSIONS=$(ask "Dimensions" "3072")
    warn "3072 dims: fragments + morpheme_dict 두 테이블을 동시 처리합니다 (v2.9.0+). post-migrate-flexible-embedding-dims required."
    ;;
  3)
    EMBEDDING_PROVIDER="ollama"
    EMBEDDING_MODEL=$(ask "Model" "nomic-embed-text")
    EMBEDDING_DIMENSIONS=$(ask "Dimensions" "768")
    ;;
  4)
    EMBEDDING_PROVIDER="localai"
    EMBEDDING_MODEL=$(ask "Model" "text-embedding-ada-002")
    EMBEDDING_DIMENSIONS=$(ask "Dimensions" "1536")
    ;;
  5)
    EMBEDDING_PROVIDER="custom"
    EMBEDDING_BASE_URL=$(ask "Base URL (e.g. http://localhost:8080/v1)")
    EMBEDDING_API_KEY=$(ask_secret "API Key")
    EMBEDDING_MODEL=$(ask "Model name")
    EMBEDDING_DIMENSIONS=$(ask "Dimensions")
    ;;
  6)
    EMBEDDING_PROVIDER=""
    ;;
  7)
    EMBEDDING_PROVIDER="transformers"
    echo "  a) Xenova/multilingual-e5-small (384d, ~150MB, default)"
    echo "  b) Xenova/bge-m3               (1024d, ~600MB, high quality multilingual)"
    EMBED_MODEL_CHOICE=$(ask "Model" "a")
    if [[ "$EMBED_MODEL_CHOICE" == "b" ]]; then
      EMBEDDING_MODEL="Xenova/bge-m3"
      EMBEDDING_DIMENSIONS="1024"
    else
      EMBEDDING_MODEL="Xenova/multilingual-e5-small"
      EMBEDDING_DIMENSIONS="384"
    fi
    warn "API keys (OPENAI/GEMINI/EMBEDDING_API_KEY) must NOT be set -- 상호 배타 가드."
    warn "Initial model download (~120MB) on first use."
    warn "fragments + morpheme_dict 두 테이블을 동시 처리합니다 (v2.9.0+). post-migrate-flexible-embedding-dims required."
    ;;
esac

echo

# LLM provider chain
info "LLM Provider Chain (formateme/consolidate/reflect 등에 사용)"
echo "  1) gemini-cli   (local CLI, requires 'gemini' binary login)"
echo "  2) codex-cli    (local CLI)"
echo "  3) copilot-cli  (local CLI)"
echo "  4) skip         (기능 일부 fallback)"
LLM_PRIMARY_CHOICE=$(ask "Primary provider" "1")

LLM_PRIMARY=""
case "$LLM_PRIMARY_CHOICE" in
  1) LLM_PRIMARY="gemini-cli" ;;
  2) LLM_PRIMARY="codex-cli" ;;
  3) LLM_PRIMARY="copilot-cli" ;;
  4) LLM_PRIMARY="" ;;
esac

LLM_FALLBACKS=""
if [[ -n "$LLM_PRIMARY" ]] && ask_yn "Configure fallback chain (recommended)?" "y"; then
  LLM_FALLBACKS='[{"provider":"codex-cli"},{"provider":"copilot-cli"}]'
fi

echo

# Write .env
info "Writing .env..."

cat > "$ENV_FILE" <<EOF
# Memento MCP environment variables
# Generated: $(date '+%Y-%m-%d %H:%M:%S')
#
# Only the values needed to start the server and the choices made during setup.
# Change everything else under Settings in the admin console: http://localhost:${PORT}/v1/internal/model/nothing
# Values saved there take precedence over this file.

# --- Server ----------------------------------------------------------
PORT=${PORT}
LOG_DIR=${LOG_DIR}
EOF

if [[ -n "$MEMENTO_ACCESS_KEY" ]]; then
  echo "MEMENTO_ACCESS_KEY=${MEMENTO_ACCESS_KEY}" >> "$ENV_FILE"
fi

if [[ -n "$MEMENTO_AUTH_DISABLED" ]]; then
  echo "MEMENTO_AUTH_DISABLED=${MEMENTO_AUTH_DISABLED}" >> "$ENV_FILE"
fi

cat >> "$ENV_FILE" <<EOF
# Encrypts secrets saved in the admin console. Keep a copy: without it the saved secrets must be entered again.
MEMENTO_ADMIN_SEAL_KEY=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64"))')

# --- PostgreSQL ------------------------------------------------------
POSTGRES_HOST=${PG_HOST}
POSTGRES_PORT=${PG_PORT}
POSTGRES_DB=${PG_DB}
POSTGRES_USER=${PG_USER}
POSTGRES_PASSWORD=${PG_PASSWORD}
DATABASE_URL=${DATABASE_URL}

# --- Redis -----------------------------------------------------------
REDIS_ENABLED=${REDIS_ENABLED}
EOF

if [[ "$REDIS_ENABLED" == "true" ]]; then
  cat >> "$ENV_FILE" <<EOF
REDIS_HOST=${REDIS_HOST}
REDIS_PORT=${REDIS_PORT}
REDIS_DB=${REDIS_DB}
EOF
  if [[ -n "$REDIS_PASSWORD" ]]; then echo "REDIS_PASSWORD=${REDIS_PASSWORD}" >> "$ENV_FILE"; fi
fi

if [[ -n "$EMBEDDING_PROVIDER" ]]; then
  cat >> "$ENV_FILE" <<EOF

# --- Embedding -------------------------------------------------------
EMBEDDING_PROVIDER=${EMBEDDING_PROVIDER}
EOF
  if [[ "$EMBEDDING_PROVIDER" == "openai" ]]; then
    echo "OPENAI_API_KEY=${EMBEDDING_API_KEY}" >> "$ENV_FILE"
  elif [[ "$EMBEDDING_PROVIDER" == "gemini" ]]; then
    echo "GEMINI_API_KEY=${EMBEDDING_API_KEY}" >> "$ENV_FILE"
  elif [[ "$EMBEDDING_PROVIDER" == "custom" ]]; then
    echo "EMBEDDING_BASE_URL=${EMBEDDING_BASE_URL}" >> "$ENV_FILE"
    echo "EMBEDDING_API_KEY=${EMBEDDING_API_KEY}" >> "$ENV_FILE"
  fi
  if [[ -n "$EMBEDDING_MODEL"      ]]; then echo "EMBEDDING_MODEL=${EMBEDDING_MODEL}" >> "$ENV_FILE"; fi
  if [[ -n "$EMBEDDING_DIMENSIONS" ]]; then echo "EMBEDDING_DIMENSIONS=${EMBEDDING_DIMENSIONS}" >> "$ENV_FILE"; fi
fi

if [[ -n "$LLM_PRIMARY" ]]; then
  cat >> "$ENV_FILE" <<EOF

# --- LLM -------------------------------------------------------------
LLM_PRIMARY=${LLM_PRIMARY}
EOF
  if [[ -n "$LLM_FALLBACKS" ]]; then echo "LLM_FALLBACKS=${LLM_FALLBACKS}" >> "$ENV_FILE"; fi
fi

success ".env written."
chmod 600 "$ENV_FILE"

echo

# npm install
if ask_yn "Run npm install?" "y"; then
  info "Running npm install..."
  npm install
  success "Packages installed."
fi

echo

# DB schema
if ask_yn "Apply PostgreSQL schema?" "y"; then
  export DATABASE_URL
  info "Running migrations..."
  npm run migrate
  success "Schema applied."

  if [[ -n "$EMBEDDING_PROVIDER" ]]; then
    _run_migration_007=false
    if [[ "${EMBEDDING_DIMENSIONS:-0}" -gt 2000 ]]; then
      warn "Dimensions ${EMBEDDING_DIMENSIONS} > 2000: fragments + morpheme_dict 두 테이블을 동시 처리합니다 (v2.9.0+). post-migrate-flexible-embedding-dims required."
      _run_migration_007=true
    elif [[ "$EMBEDDING_PROVIDER" == "transformers" ]]; then
      warn "transformers provider: fragments + morpheme_dict 두 테이블을 동시 처리합니다 (v2.9.0+). post-migrate-flexible-embedding-dims recommended."
      _run_migration_007=true
    fi

    if [[ "$_run_migration_007" == "true" ]]; then
      if ask_yn "Run post-migrate-flexible-embedding-dims (embedding dimension update)?" "y"; then
        EMBEDDING_DIMENSIONS="$EMBEDDING_DIMENSIONS" DATABASE_URL="$DATABASE_URL" \
          node scripts/post-migrate-flexible-embedding-dims.js
        success "post-migrate-flexible-embedding-dims done."
      fi
    fi
  fi

  if [[ -n "$EMBEDDING_PROVIDER" ]]; then
    if ask_yn "Run L2 normalization on existing vectors? (one-time)" "y"; then
      node scripts/normalize-vectors.js
      success "L2 normalization done."

      if ask_yn "Verify embedding dimension consistency (fragments + morpheme_dict)?" "y"; then
        DATABASE_URL="$DATABASE_URL" EMBEDDING_DIMENSIONS="$EMBEDDING_DIMENSIONS" \
          node -e "import('./scripts/check-embedding-consistency.js').then(async ({ checkEmbeddingConsistency }) => { const ok = await checkEmbeddingConsistency(); process.exit(ok ? 0 : 1); });" \
          && success "Consistency check passed." \
          || warn "Consistency check failed. See above for details."
      fi
    fi
  fi
fi

echo
echo -e "${GREEN}${BOLD}------------------------------------------${RESET}"
echo -e "${GREEN}${BOLD}  Setup complete. Start: node server.js${RESET}"
echo -e "${GREEN}${BOLD}------------------------------------------${RESET}"
echo
echo "Next steps:"
echo "  - Test health:    curl http://localhost:${PORT}/health"
echo "  - Integration:    npm run test:integration:llm  (requires E2E_LLM_* env vars)"
echo "  - Documentation:  docs/INSTALL.md, docs/embedding-local.md, SKILL.md"
echo
