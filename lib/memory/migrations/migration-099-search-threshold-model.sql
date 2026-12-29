-- migration-099-search-threshold-model.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-29
--
-- 학습된 검색 유사도 하한을 임베딩 모델별로 나눠 저장한다. 모델마다 유사도 값의 대역이 달라 한 모델에서 배운 하한을
-- 다른 모델에 쓸 수 없다. 이 열이 생기기 전의 행은 어느 모델에서 배운 값인지 알 수 없어 빈 문자열로 두고 읽지 않는다.
-- 새 값은 검색 50번 뒤부터 쓰인다.
-- 멱등: 열과 색인이 이미 있으면 다시 만들지 않는다.

SET LOCAL lock_timeout = '3s';

ALTER TABLE agent_memory.search_param_thresholds
    ADD COLUMN IF NOT EXISTS embedding_model text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_search_param_thresholds_scope_model
    ON agent_memory.search_param_thresholds (key_id, query_type, hour_bucket, embedding_model);

ALTER TABLE agent_memory.search_param_thresholds
    DROP CONSTRAINT IF EXISTS search_param_thresholds_key_id_query_type_hour_bucket_key;
