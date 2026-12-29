-- migration-101-feedback-insufficiency-reason.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-29
--
-- tool_feedback에 insufficiency_reason(관련은 있었지만 충분하지 않았던 이유)을 더한다.
--   missing_detail 필요한 내용이 없음   outdated 지금과 다름   truncated 본문이 잘림   too_few 일부만 나옴   other 그 외
-- relevant=true, sufficient=false인 피드백에서만 쓴다(lib/memory/signals/FeedbackReason.js).
-- 멱등: 열은 없을 때만 만들고 제약은 지운 뒤 같은 이름으로 다시 만든다. tool_feedback은 작은 표라 검증을 같은 문장에서 한다.

SET LOCAL lock_timeout = '3s';

ALTER TABLE agent_memory.tool_feedback
  ADD COLUMN IF NOT EXISTS insufficiency_reason TEXT;

ALTER TABLE agent_memory.tool_feedback
  DROP CONSTRAINT IF EXISTS tool_feedback_insufficiency_reason_check;

ALTER TABLE agent_memory.tool_feedback
  ADD CONSTRAINT tool_feedback_insufficiency_reason_check
  CHECK (insufficiency_reason IS NULL OR insufficiency_reason IN ('missing_detail', 'outdated', 'truncated', 'too_few', 'other'));
