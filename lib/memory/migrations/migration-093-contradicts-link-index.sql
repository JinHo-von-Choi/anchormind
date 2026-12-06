-- migration-093-contradicts-link-index.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-06
--
-- contradicts 링크만 담는 부분 색인. 관리 화면의 모순 목록(GET /memory/conflicts)이 최근 contradicts 링크를
-- 시간 역순으로 읽는다. contradicts 링크는 전체 링크의 극히 일부라서, 이 색인이 없으면 링크 표 전체를 훑는다.
--
-- fragment_links는 대형 표라 운영에서는 online-index로 먼저 만들고 이 마이그레이션은 이미 있는 색인을 건너뛴다
-- (scripts/ops/index-manifest.json).
-- 멱등: 색인이 이미 있으면 다시 만들지 않는다.

SET LOCAL lock_timeout = '3s';

CREATE INDEX IF NOT EXISTS idx_fragment_links_contradicts
    ON agent_memory.fragment_links (created_at DESC)
 WHERE relation_type = 'contradicts';
