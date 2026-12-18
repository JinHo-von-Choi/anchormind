-- migration-094: 기억이 남은 API 키를 지우지 못하게 하기
-- 작성자: 최진호
-- 작성일: 2026-12-18
--
-- fragments.key_id 외래 키를 ON DELETE RESTRICT로 맞춘다. migration-004의 외래 키는 ON DELETE SET NULL이라, 키를 지우면
-- 그 키의 파편이 마스터 파편이 되어 마스터의 recall에 섞인다. 파편 표를 다시 만든 설치에는 외래 키가 없어서 파편이
-- 없는 키를 가리킨 채 남는다.
--
-- 외래 키 이름은 설치마다 다를 수 있어 카탈로그에서 찾는다. 먼저 NOT VALID로 더해 쓰기를 오래 막지 않는다. 없는 키를
-- 가리키는 파편이 없으면 바로 VALIDATE하고, 있으면 NOT VALID로 둔다. NOT VALID여도 새로 쓰는 행과 키 삭제는 검사한다.
--
-- 멱등: ON DELETE RESTRICT인 외래 키가 하나만 있으면 아무것도 바꾸지 않는다.

SET LOCAL lock_timeout = '3s';

DO $$
DECLARE
  fk   RECORD;
  kept BOOLEAN := FALSE;
BEGIN -- PL/pgSQL 블록
  FOR fk IN
    SELECT c.conname, c.confdeltype
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f'
       AND c.conrelid  = 'agent_memory.fragments'::regclass
       AND c.confrelid = 'agent_memory.api_keys'::regclass
       AND array_length(c.conkey, 1) = 1
       AND a.attname = 'key_id'
     ORDER BY (c.confdeltype = 'r') DESC, c.conname
  LOOP
    IF fk.confdeltype = 'r' AND NOT kept THEN
      kept := TRUE;
    ELSE
      EXECUTE format('ALTER TABLE agent_memory.fragments DROP CONSTRAINT %I', fk.conname);
    END IF;
  END LOOP;

  IF NOT kept THEN
    ALTER TABLE agent_memory.fragments
      ADD CONSTRAINT fragments_key_id_restrict_fkey
      FOREIGN KEY (key_id) REFERENCES agent_memory.api_keys(id) ON DELETE RESTRICT NOT VALID;
    IF NOT EXISTS (
      SELECT 1 FROM agent_memory.fragments f
       WHERE f.key_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM agent_memory.api_keys k WHERE k.id = f.key_id)
    ) THEN
      ALTER TABLE agent_memory.fragments VALIDATE CONSTRAINT fragments_key_id_restrict_fkey;
    END IF;
  END IF;
END $$;
