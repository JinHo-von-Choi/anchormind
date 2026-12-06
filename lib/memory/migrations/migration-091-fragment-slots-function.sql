-- migration-091-fragment-slots-function.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-06
--
-- 키워드 배열에서 slot 이름만 뽑는 함수. remember의 slot은 키워드 slot:<이름>으로 저장된다
-- (lib/memory/write/Slot.js). slot_list 도구와 긴 파편 분할 제외 조건이 이 함수를 쓰고,
-- migration-092의 부분 색인이 같은 식을 조건으로 둔다. 키워드 순서대로 접두어를 뗀 이름을 돌려주고,
-- slot 키워드가 없으면 빈 배열을 돌려준다.
--
-- 색인 식에 쓰므로 IMMUTABLE로 두고 search_path를 고정한다. 색인을 online-index로 먼저 만들 때는
-- 이 파일을 먼저 실행한다(docs/operations/online-migration.md).
-- 멱등: 같은 정의로 다시 만든다.

CREATE OR REPLACE FUNCTION agent_memory.fragment_slots(keywords text[])
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT COALESCE(array_agg(substr(k, 6) ORDER BY o), '{}'::text[])
    FROM unnest(keywords) WITH ORDINALITY AS t(k, o)
   WHERE k LIKE 'slot:%' AND length(k) > 5
$$;
