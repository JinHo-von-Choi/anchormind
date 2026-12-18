-- migration-096-admin-jobs-and-trash.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-18
--
-- 관리자가 파편 여러 건을 한 번에 처리하는 작업과 휴지통.
--
-- admin_jobs       작업 하나. 미리보기가 대상을 확정해 만들고, 실행과 되돌리기가 상태를 바꾼다.
-- admin_job_items  작업의 대상 하나(파편 id 또는 링크 id)와 바꾸기 전 값, 바꾼 뒤 값, 처리 결과.
--                  파편 본문은 담지 않는다.
-- fragment_trash   휴지통과 보류함. 파편 행은 valid_to로 닫힌 채 fragments에 남고, 이 표가 지운 사람과
--                  시각, 완전히 지울 시각, 닫기 전의 valid_to를 기억한다. 보류함(held)은 완전히 지울
--                  시각이 없다. 파편이 지워지면 함께 지워진다.
--
-- 런타임 역할을 나눠 쓰는 설치는 세 표의 SELECT, INSERT, UPDATE, DELETE 권한을 런타임 역할에 준다
-- (docs/operations/row-level-security.md).
-- 멱등: IF NOT EXISTS를 쓴다.

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS agent_memory.admin_jobs (
  id            uuid        PRIMARY KEY,
  kind          text        NOT NULL,
  status        text        NOT NULL DEFAULT 'previewed'
                CHECK (status IN ('previewed', 'running', 'paused', 'cleanup_pending', 'completed',
                                  'rolling_back', 'rolled_back', 'failed')),
  params        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  selection     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  summary       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  key_ids       text[]      NOT NULL DEFAULT '{}',
  planned       integer     NOT NULL DEFAULT 0,
  created_by    text        NOT NULL,
  started_by    text,
  rolled_back_by text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz
);

CREATE INDEX IF NOT EXISTS idx_admin_jobs_created ON agent_memory.admin_jobs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_jobs_active  ON agent_memory.admin_jobs (status)
 WHERE status IN ('running', 'paused', 'cleanup_pending', 'rolling_back');

CREATE TABLE IF NOT EXISTS agent_memory.admin_job_items (
  job_id    uuid    NOT NULL REFERENCES agent_memory.admin_jobs (id) ON DELETE CASCADE,
  seq       integer NOT NULL,
  target_id text    NOT NULL,
  action    text,
  state     text    NOT NULL
            CHECK (state IN ('planned', 'excluded', 'conflict', 'done', 'undone', 'undo_conflict')),
  reason    text,
  cleaned   boolean NOT NULL DEFAULT false,
  before    jsonb   NOT NULL DEFAULT '{}'::jsonb,
  after     jsonb,
  PRIMARY KEY (job_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_admin_job_items_state ON agent_memory.admin_job_items (job_id, state, seq);

CREATE TABLE IF NOT EXISTS agent_memory.fragment_trash (
  fragment_id       text        PRIMARY KEY REFERENCES agent_memory.fragments (id) ON DELETE CASCADE,
  kind              text        NOT NULL DEFAULT 'trash' CHECK (kind IN ('trash', 'held')),
  job_id            uuid,
  trashed_by        text        NOT NULL,
  trashed_at        timestamptz NOT NULL DEFAULT now(),
  purge_after       timestamptz,
  previous_valid_to timestamptz
);

CREATE INDEX IF NOT EXISTS idx_fragment_trash_kind  ON agent_memory.fragment_trash (kind, trashed_at DESC);
CREATE INDEX IF NOT EXISTS idx_fragment_trash_purge ON agent_memory.fragment_trash (purge_after)
 WHERE purge_after IS NOT NULL;
