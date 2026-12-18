-- migration-098-link-producer.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-18
--
-- 링크를 만든 경로의 이름(LinkStore의 producer). link 도구로 만든 링크는 link_tool이다. 관리 콘솔이 사람이나
-- 에이전트가 직접 만든 링크를 자동으로 만든 링크와 구분하는 데 쓴다. 이 열이 생기기 전의 링크는 NULL이다.
-- 기본값 없는 열이라 표를 다시 쓰지 않는다.
-- 멱등: 열이 이미 있으면 더하지 않는다.

SET LOCAL lock_timeout = '3s';

ALTER TABLE agent_memory.fragment_links ADD COLUMN IF NOT EXISTS producer text;
