-- migration-095-workspace-source-values.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-18
--
-- fragments.workspace_source에 두 값을 더한다.
--   session  요청에 workspace가 없어 세션에 묶인 workspace로 저장했다
--   admin    관리자가 workspace를 정했다(파편 이동, workspace 합치기)
--
-- 제약은 NOT VALID로 더한 뒤 검증한다. 검증은 쓰기를 막지 않는 잠금으로 표를 읽는다.
-- 멱등: 같은 정의로 다시 만든다.

SET LOCAL lock_timeout = '3s';

ALTER TABLE agent_memory.fragments DROP CONSTRAINT IF EXISTS fragments_workspace_source_check;
ALTER TABLE agent_memory.fragments ADD CONSTRAINT fragments_workspace_source_check
  CHECK (workspace_source IS NULL
         OR workspace_source = ANY (ARRAY['explicit', 'session', 'key_default', 'inferred', 'unscoped', 'admin']))
  NOT VALID;
ALTER TABLE agent_memory.fragments VALIDATE CONSTRAINT fragments_workspace_source_check;
