-- 행 수준 보안 정책의 설정값을 질의마다 한 번만 계산한다.
-- 정책이 행마다 current_setting()과 row_scope_matches()를 부르면, 표 소유자가 아닌 계정으로 접속한 서버의 검색이
-- 느려진다. 값을 (SELECT ...)로 감싸면 PostgreSQL이 질의를 시작할 때 한 번 계산해 재사용한다.
-- 허용하는 행은 이전 정책과 같다. row_scope_matches()는 이전 정책으로 되돌릴 때 필요하므로 남긴다.
SET LOCAL lock_timeout = '3s';

-- 범위 필수 모드가 아니거나 서비스, 마스터 주체이면 모든 행을 허용한다.
CREATE OR REPLACE FUNCTION agent_memory.row_scope_open()
RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT current_setting('app.require_row_scope', true) IS DISTINCT FROM 'on'
      OR COALESCE(current_setting('app.row_scope_kind', true) IN ('service', 'master'), false)
$$;

-- 키 주체가 볼 수 있는 키 목록. 다른 주체이면 빈 배열이다.
CREATE OR REPLACE FUNCTION agent_memory.row_scope_keys()
RETURNS text[] LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN current_setting('app.row_scope_kind', true) = 'key' THEN array_remove(
    ARRAY[NULLIF(current_setting('app.current_key_id', true), ''), NULLIF(current_setting('app.row_scope_key', true), '')]
      || COALESCE(string_to_array(NULLIF(current_setting('app.current_key_ids', true), ''), ','), '{}'), NULL)
  ELSE '{}'::text[] END
$$;

-- 시스템이나 관리 주체이면 모든 행을 허용한다.
CREATE OR REPLACE FUNCTION agent_memory.row_subject_all()
RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT COALESCE(current_setting('app.current_agent_id', true) IN ('system', 'admin'), false)
$$;

-- 질의가 넘긴 키 목록. 넘기지 않았으면 NULL이다.
CREATE OR REPLACE FUNCTION agent_memory.row_query_keys()
RETURNS text[] LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(array_remove(
    ARRAY[NULLIF(current_setting('app.current_key_id', true), '')]
      || COALESCE(string_to_array(NULLIF(current_setting('app.current_key_ids', true), ''), ','), '{}'), NULL), '{}')
$$;

DROP POLICY IF EXISTS fragment_isolation_policy ON agent_memory.fragments;
CREATE POLICY fragment_isolation_policy ON agent_memory.fragments
  USING (
    (SELECT agent_memory.row_subject_all())
    OR ((agent_id = 'default' OR agent_id = (SELECT current_setting('app.current_agent_id', true)))
        AND ((SELECT agent_memory.row_query_keys() IS NULL) OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])))
  )
  WITH CHECK (
    (SELECT agent_memory.row_subject_all())
    OR ((agent_id = 'default' OR agent_id = (SELECT current_setting('app.current_agent_id', true)))
        AND ((SELECT agent_memory.row_query_keys() IS NULL) OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])))
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.fragments;
CREATE POLICY required_row_scope ON agent_memory.fragments AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  )
  WITH CHECK (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.fragment_digest;
CREATE POLICY required_row_scope ON agent_memory.fragment_digest AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  )
  WITH CHECK (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.fragment_synthetic_query;
CREATE POLICY required_row_scope ON agent_memory.fragment_synthetic_query AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  )
  WITH CHECK (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.fragment_use_events;
CREATE POLICY required_row_scope ON agent_memory.fragment_use_events AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  )
  WITH CHECK (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.idempotency_records;
CREATE POLICY required_row_scope ON agent_memory.idempotency_records AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  )
  WITH CHECK (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.lesson_outcomes;
CREATE POLICY required_row_scope ON agent_memory.lesson_outcomes AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  )
  WITH CHECK (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.tool_feedback_fragments;
CREATE POLICY required_row_scope ON agent_memory.tool_feedback_fragments AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  )
  WITH CHECK (
    (SELECT agent_memory.row_scope_open())
    OR key_id = ANY ((SELECT agent_memory.row_scope_keys())::text[])
    OR (key_id IS NULL AND (SELECT current_setting('app.row_scope_kind', true)) = 'global')
  );

DROP POLICY IF EXISTS fsq_isolation_policy ON agent_memory.fragment_synthetic_query;
CREATE POLICY fsq_isolation_policy ON agent_memory.fragment_synthetic_query
  USING ((SELECT agent_memory.row_subject_all()) OR agent_id = 'default' OR agent_id = (SELECT current_setting('app.current_agent_id', true)));

DROP POLICY IF EXISTS idem_isolation_policy ON agent_memory.idempotency_records;
CREATE POLICY idem_isolation_policy ON agent_memory.idempotency_records
  USING ((SELECT agent_memory.row_subject_all()) OR agent_id = 'default' OR agent_id = (SELECT current_setting('app.current_agent_id', true)));

DROP POLICY IF EXISTS fdigest_isolation_policy ON agent_memory.fragment_digest;
CREATE POLICY fdigest_isolation_policy ON agent_memory.fragment_digest
  USING (
    (SELECT agent_memory.row_subject_all())
    OR ((agent_id = 'default' OR agent_id = (SELECT current_setting('app.current_agent_id', true)))
        AND ((SELECT COALESCE(current_setting('app.current_key_id', true), '')) = ''
             OR key_id = (SELECT current_setting('app.current_key_id', true))))
  );

DROP POLICY IF EXISTS fragment_use_events_isolation_policy ON agent_memory.fragment_use_events;
CREATE POLICY fragment_use_events_isolation_policy ON agent_memory.fragment_use_events
  USING (
    (SELECT agent_memory.row_subject_all())
    OR (SELECT agent_memory.row_query_keys() IS NULL)
    OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])
  )
  WITH CHECK (
    (SELECT agent_memory.row_subject_all())
    OR (SELECT agent_memory.row_query_keys() IS NULL)
    OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])
  );

DROP POLICY IF EXISTS lesson_outcomes_isolation_policy ON agent_memory.lesson_outcomes;
CREATE POLICY lesson_outcomes_isolation_policy ON agent_memory.lesson_outcomes
  USING (
    (SELECT agent_memory.row_subject_all())
    OR (SELECT agent_memory.row_query_keys() IS NULL)
    OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])
  )
  WITH CHECK (
    (SELECT agent_memory.row_subject_all())
    OR (SELECT agent_memory.row_query_keys() IS NULL)
    OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])
  );

DROP POLICY IF EXISTS tool_feedback_fragments_isolation_policy ON agent_memory.tool_feedback_fragments;
CREATE POLICY tool_feedback_fragments_isolation_policy ON agent_memory.tool_feedback_fragments
  USING (
    (SELECT agent_memory.row_subject_all())
    OR (SELECT agent_memory.row_query_keys() IS NULL)
    OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])
  )
  WITH CHECK (
    (SELECT agent_memory.row_subject_all())
    OR (SELECT agent_memory.row_query_keys() IS NULL)
    OR key_id = ANY ((SELECT agent_memory.row_query_keys())::text[])
  );

DROP POLICY IF EXISTS fragment_links_isolation_policy ON agent_memory.fragment_links;
CREATE POLICY fragment_links_isolation_policy ON agent_memory.fragment_links
  USING (
    (SELECT agent_memory.row_subject_all())
    OR EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_links.from_id)
  )
  WITH CHECK (
    (SELECT agent_memory.row_subject_all())
    OR EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_links.from_id)
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.fragment_links;
CREATE POLICY required_row_scope ON agent_memory.fragment_links AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR ((SELECT current_setting('app.row_scope_kind', true)) IN ('key', 'global')
        AND EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_links.from_id)
        AND EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_links.to_id))
  );

DROP POLICY IF EXISTS fragment_lineage_isolation_policy ON agent_memory.fragment_lineage;
CREATE POLICY fragment_lineage_isolation_policy ON agent_memory.fragment_lineage
  USING (
    (SELECT agent_memory.row_subject_all())
    OR EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_lineage.child_id)
  )
  WITH CHECK (
    (SELECT agent_memory.row_subject_all())
    OR EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_lineage.child_id)
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.fragment_lineage;
CREATE POLICY required_row_scope ON agent_memory.fragment_lineage AS RESTRICTIVE
  USING (
    (SELECT agent_memory.row_scope_open())
    OR EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_lineage.child_id)
  );

DROP POLICY IF EXISTS required_row_scope ON agent_memory.fragment_segment;
CREATE POLICY required_row_scope ON agent_memory.fragment_segment AS RESTRICTIVE
  USING (
    (SELECT current_setting('app.require_row_scope', true)) IS DISTINCT FROM 'on'
    OR EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = fragment_segment.fragment_id)
  );
