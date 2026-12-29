-- migration-102-server-settings.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-29
--
-- 관리자 화면에서 저장한 서버 설정과 그 기록을 둔다.
--   server_settings           저장한 값. 있으면 환경 변수와 .env보다 먼저 쓴다. 비밀값은 봉인한 문자열이다(sealed).
--   server_setting_revisions  한 번에 저장한 변경 묶음. 이전 값이 있어 되돌릴 수 있다.
--     waiting    재시작하면 적용된다
--     applying   이 값으로 기동하는 중이다
--     confirming 적용했고, 화면에서 "유지"를 누르기를 기다린다(confirm_until이 지나면 되돌린다)
--     ok         적용했다
--     failed     기동하지 못해 이전 값으로 돌아갔다
--     reverted   확인하지 않아 이전 값으로 돌아갔다
--   server_instances          같은 DB를 쓰는 서버와 각 서버가 적용한 번호
--   usage_daily_counts        하루 단위 합계(항목, 키, 건수, 1분 최고 횟수). 기억의 내용은 담지 않는다.
--   settings_attention_acks   "확인이 필요한 것"에서 이대로 두기로 한 항목
--   embedding_rebuilds        임베딩 모델을 바꾸는 작업
-- 멱등: 표와 색인은 없을 때만 만든다.

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS agent_memory.server_settings (
  name        TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  sealed      BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by  TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_memory.server_setting_revisions (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changes        JSONB NOT NULL,
  reason         TEXT,
  status         TEXT NOT NULL,
  needs_restart  BOOLEAN NOT NULL DEFAULT FALSE,
  reverts        BIGINT REFERENCES agent_memory.server_setting_revisions (id),
  created_by     TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applying_by    TEXT,
  applying_at    TIMESTAMPTZ,
  confirm_until  TIMESTAMPTZ,
  settled_at     TIMESTAMPTZ,
  error          TEXT,
  CONSTRAINT server_setting_revisions_status_check
    CHECK (status IN ('waiting', 'applying', 'confirming', 'ok', 'failed', 'reverted'))
);

CREATE INDEX IF NOT EXISTS idx_server_setting_revisions_open
  ON agent_memory.server_setting_revisions (status)
  WHERE status IN ('waiting', 'applying', 'confirming');

CREATE TABLE IF NOT EXISTS agent_memory.server_instances (
  id                    TEXT PRIMARY KEY,
  started_at            TIMESTAMPTZ NOT NULL,
  seen_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ready                 BOOLEAN NOT NULL DEFAULT FALSE,
  revision              BIGINT NOT NULL DEFAULT 0,
  can_restart           BOOLEAN NOT NULL DEFAULT FALSE,
  restart_requested_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS agent_memory.usage_daily_counts (
  day              DATE NOT NULL,
  item             TEXT NOT NULL,
  key_id           TEXT NOT NULL DEFAULT '',
  count            BIGINT NOT NULL DEFAULT 0,
  peak_per_minute  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, item, key_id)
);

CREATE INDEX IF NOT EXISTS idx_usage_daily_counts_item_day
  ON agent_memory.usage_daily_counts (item, day);

CREATE TABLE IF NOT EXISTS agent_memory.settings_attention_acks (
  item       TEXT PRIMARY KEY,
  reason     TEXT,
  count_at   BIGINT NOT NULL DEFAULT 0,
  acked_by   TEXT NOT NULL,
  acked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_memory.embedding_rebuilds (
  id           UUID PRIMARY KEY,
  status       TEXT NOT NULL,
  provider     TEXT NOT NULL,
  model        TEXT NOT NULL,
  dimensions   INTEGER NOT NULL,
  settings     JSONB NOT NULL,
  progress     JSONB NOT NULL DEFAULT '{}'::jsonb,
  error        TEXT,
  created_by   TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at  TIMESTAMPTZ,
  CONSTRAINT embedding_rebuilds_status_check
    CHECK (status IN ('running', 'paused', 'ready', 'swapped', 'cancelled', 'failed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_embedding_rebuilds_open
  ON agent_memory.embedding_rebuilds ((TRUE))
  WHERE status IN ('running', 'paused', 'ready');
