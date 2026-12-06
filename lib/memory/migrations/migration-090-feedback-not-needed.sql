-- migration-090-feedback-not-needed.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-06
--
-- tool_feedback.irrelevance_reason에 not_needed(이번 작업에 기억이 필요 없었다)를 더한다.
-- 이 사유는 검색 품질 집계의 분모에서 빠지고 파편·링크 점수를 내리지 않는다
-- (lib/memory/processors/MemoryRecaller.js toolFeedback, lib/tools/memory.js tool_toolFeedback).
-- 멱등: 제약을 지우고 같은 이름으로 다시 만든다. 새 허용 목록은 이전 목록을 포함하므로 기존 행은 모두 통과한다.
-- tool_feedback은 작은 표라 검증을 같은 문장에서 한다.

SET LOCAL lock_timeout = '3s';

ALTER TABLE agent_memory.tool_feedback
  DROP CONSTRAINT IF EXISTS tool_feedback_irrelevance_reason_check;

ALTER TABLE agent_memory.tool_feedback
  ADD CONSTRAINT tool_feedback_irrelevance_reason_check
  CHECK (irrelevance_reason IS NULL OR irrelevance_reason IN ('not_stored', 'search_miss', 'scope_leak', 'topic_mismatch', 'not_needed', 'other'));
