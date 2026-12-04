-- migration-089-drop-workspace-source-index.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-04
--
-- migration-040이 만든 idx_fragments_workspace_source를 지운다.
-- workspace_source를 조건으로 쓰는 질의가 없어서, 파편을 쓰고 고칠 때 색인을 갱신하는 비용만 든다.
-- workspace_source 열과 값은 그대로 둔다.
--
-- 다른 질의가 잡은 잠금을 오래 기다리지 않게 lock_timeout을 둔다. 시간 안에 못 잡으면 실패하고
-- 적용 이력에 남지 않으므로 다시 실행한다.
-- 멱등: 색인이 없으면 아무것도 지우지 않는다.

SET LOCAL lock_timeout = '3s';

DROP INDEX IF EXISTS agent_memory.idx_fragments_workspace_source;
