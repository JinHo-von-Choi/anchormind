-- 본문 어휘 채널의 GIN 색인
--
-- 작성자: 최진호
-- 작성일: 2026-12-29
--
-- 어휘 채널은 이 색인이 있을 때만 검색에 참여한다(LexicalSchema). 새로 설치한 DB에서도 기본값(MEMENTO_LEXICAL_CHANNEL=on)
-- 대로 동작하도록 마이그레이션에서 만든다.
-- 파편이 많은 운영 DB는 scripts/ops/online-index.mjs 로 먼저 만든다(scripts/ops/index-manifest.json).
-- 아래 IF NOT EXISTS 문은 이미 만든 색인을 건너뛴다(docs/operations/online-migration.md).

SET LOCAL lock_timeout = '3s';

CREATE INDEX IF NOT EXISTS idx_fragments_content_tokens
    ON agent_memory.fragments USING gin (content_tokens);
