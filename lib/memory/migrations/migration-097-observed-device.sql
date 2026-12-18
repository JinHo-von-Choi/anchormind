-- migration-097-observed-device.sql
--
-- 작성자: 최진호
-- 작성일: 2026-12-18
--
-- 파편을 저장한 장비의 이름(X-Memento-Device 헤더 또는 훅이 보낸 호스트 이름). recall이 다른 장비에서 저장한
-- fact를 표시하는 데 쓴다. 값이 없으면 장비를 알 수 없는 파편이다. 기본값 없는 열이라 표를 다시 쓰지 않는다.
-- 멱등: 열이 이미 있으면 더하지 않는다.

SET LOCAL lock_timeout = '3s';

ALTER TABLE agent_memory.fragments ADD COLUMN IF NOT EXISTS observed_device text;
