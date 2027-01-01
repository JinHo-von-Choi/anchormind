#!/usr/bin/env bash
# run-e2e-tests.sh — Docker 기반 E2E 테스트 러너
#
# 작성자: 최진호
# 수정일: 2026-12-31
#
# 목적: 시험용 PostgreSQL 컨테이너를 띄워 마이그레이션한 뒤 tests/e2e/*.test.js를 실행하고 컨테이너를 지운다.
#       도중에 실패하거나 끊겨도 컨테이너를 지운다.
# 의존: Docker, docker compose, .env.test
# 환경 변수: MEMENTO_TEST_DB_PORT(기본 35433). 이 포트를 다른 프로그램이 쓰고 있으면 바꾼다.
# 관련 문서: docs/testing.md

set -euo pipefail
cd "$(dirname "$0")/.."

export MEMENTO_TEST_DB_PORT="${MEMENTO_TEST_DB_PORT:-35433}"
compose() { docker compose -p memento-e2e -f docker-compose.test.yml "$@"; }

echo "[e2e] PostgreSQL 컨테이너 기동..."
trap 'echo "[e2e] 컨테이너 정리..."; compose down -v' EXIT
compose up -d postgres-test

# 이미지가 초기화하는 동안 잠깐 뜨는 서버는 TCP로 접속을 받지 않으므로 TCP로 확인한다.
echo "[e2e] DB 응답 대기..."
for i in $(seq 1 60); do
  compose exec -T postgres-test pg_isready -q -h 127.0.0.1 -U memento -d memento_test && break
  [[ "$i" == 60 ]] && { echo "[e2e] DB가 60초 안에 응답하지 않았다" >&2; exit 1; }
  sleep 1
done

# 셸에 운영 DB 주소가 있어도 시험 DB에만 접속하게 한다.
export DOTENV_CONFIG_PATH=.env.test
export POSTGRES_HOST=localhost POSTGRES_PORT="$MEMENTO_TEST_DB_PORT"
export POSTGRES_DB=memento_test POSTGRES_USER=memento POSTGRES_PASSWORD=memento_test
export DATABASE_URL="postgresql://memento:memento_test@localhost:${MEMENTO_TEST_DB_PORT}/memento_test"
export MEMENTO_DB_OWNER_URL=""

echo "[e2e] 마이그레이션 실행..."
compose exec -T postgres-test psql -q -U memento -d memento_test -c "CREATE EXTENSION IF NOT EXISTS vector"
npm run migrate

echo "[e2e] 테스트 실행..."
npm run test:e2e
