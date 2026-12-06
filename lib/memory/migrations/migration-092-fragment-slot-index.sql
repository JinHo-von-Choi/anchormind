-- migration-092-fragment-slot-index.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-06
--
-- slot 키워드가 있는 파편만 담는 부분 색인. slot_list(lib/memory/read/SlotList.js)가 키 범위의 slot 파편을
-- 이 색인으로 찾는다. slot 파편은 전체 파편의 극히 일부라서, 이 색인이 없으면 호출마다 키의 파편 전체를 훑는다.
-- 질의의 조건식은 색인 조건과 글자까지 같아야 쓰인다. migration-091의 함수가 먼저 있어야 한다.
--
-- fragments는 대형 표라 운영에서는 online-index로 먼저 만들고 이 마이그레이션은 이미 있는 색인을 건너뛴다
-- (scripts/ops/index-manifest.json).
-- 멱등: 색인이 이미 있으면 다시 만들지 않는다.

SET LOCAL lock_timeout = '3s';

CREATE INDEX IF NOT EXISTS idx_fragments_slot
    ON agent_memory.fragments (key_id, created_at DESC, id DESC)
 WHERE agent_memory.fragment_slots(keywords) <> '{}'::text[];
