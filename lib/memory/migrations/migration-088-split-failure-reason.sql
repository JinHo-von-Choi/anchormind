-- migration-088-split-failure-reason.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-03
--
-- 긴 파편 분할의 마지막 실패 사유와 같은 사유로 이어서 실패한 횟수를 담는 열.
-- 원문이 그대로면 다시 실패하는 사유는 횟수에 따라 다음 시도까지의 대기를 늘린다
-- (lib/memory/consolidate/ConsolidatorGC.js buildSplitCandidateQuery).
-- 멱등: 열이 이미 있으면 더하지 않는다. 기본값이 상수라 표를 다시 쓰지 않는다.

SET LOCAL lock_timeout = '3s';

ALTER TABLE agent_memory.fragments
  ADD COLUMN IF NOT EXISTS split_failure_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS split_failure_count SMALLINT NOT NULL DEFAULT 0;
