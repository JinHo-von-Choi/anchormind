# symbolic-hard-gate 운영 가이드

작성자: 최진호
작성일: 2026-04-16

## 개요

특정 API 키에서 PolicyRules violations 발생 시 `remember()` 저장을 거부한다. 기본 비활성(false). 키 단위 opt-in 방식으로 동작하며, 마스터 키(keyId=NULL)는 항상 제외된다.

## 활성화

admin console 키 상세의 ACCESS POLICY에서 SYMBOLIC HARD GATE를 켜거나 `PATCH /v1/internal/model/nothing/keys/:id/policy`에 `{ "symbolic_hard_gate": true }`를 보낸다. 이 프로세스의 캐시는 비워지지만 진행 중이던 조회가 이전 값을 쓸 수 있어, 변경은 늦어도 약 30초 안에 적용된다(다른 인스턴스도 같다). 변경은 감사 로그에 남는다. SQL로 직접 바꾸는 경우는 다음과 같다.

```sql
UPDATE agent_memory.api_keys
SET    symbolic_hard_gate = true
WHERE  id = '<key_uuid>';
```

캐시 갱신: SQL로 바꾼 경우 `ApiKeyStore` 30초 TTL이 만료되면 자동 반영된다. 즉시 적용이 필요하면 `invalidateHardGateCache(keyId)` 호출 또는 서버 재시작.

## 비활성화

```sql
UPDATE agent_memory.api_keys
SET    symbolic_hard_gate = false
WHERE  id = '<key_uuid>';
```

## 동작 확인

`caseId`를 넣고 `resolutionStatus`를 빼면 `isError: true`인 도구 결과로 거부된다.

```bash
curl -X POST http://localhost:57332/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <api_key>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"remember","arguments":{"content":"배포가 502로 실패한다","type":"error","topic":"test","workspace":"","caseId":"debug-502"}}}'
```

기대 응답 본문 (hard gate 활성화 + PolicyRules 위반 시):

```json
{
  "success": false,
  "code": "SYMBOLIC_POLICY_VIOLATION",
  "error": "policy_violation: caseIdHasResolutionStatus",
  "problems": [{ "param": "resolutionStatus", "rule": "policy", "policy": "caseIdHasResolutionStatus" }],
  "fix": "caseId와 함께 resolutionStatus를 넣으세요. 진행 중이면 \"open\", 끝났으면 \"resolved\", 그만뒀으면 \"abandoned\"입니다.",
  "example": { "tool": "remember", "arguments": { "content": "<<보낸 content 그대로>>", "topic": "<<보낸 topic 그대로>>", "type": "error", "workspace": "", "caseId": "<<보낸 caseId 그대로>>", "resolutionStatus": "<<open, resolved, abandoned 가운데 맞는 하나>>" } },
  "retryable": true,
  "violations": ["caseIdHasResolutionStatus"]
}
```

`violations`에 위반한 규칙 이름이, `fix`에 고치는 법이 들어 있다. `MEMENTO_INPUT_ERROR_FORMAT=protocol`이면 JSON-RPC 오류 `-32003`과 `error.data.violations`로 응답한다.

## 모니터링

```
rate(memento_symbolic_gate_blocked_total{phase="policy"}[5m])
```

Prometheus에서 hard gate 차단 발생 빈도를 추적한다.

`/metrics` 엔드포인트는 master key 인증을 요구한다. Prometheus scrape config에 `Authorization: Bearer <MEMENTO_ACCESS_KEY>` 헤더를 포함시킬 것.

```bash
# 수동 확인
curl -H "Authorization: Bearer <MEMENTO_ACCESS_KEY>" http://localhost:57332/metrics | grep memento_symbolic
```

## 마스터 키 예외

`MEMENTO_ACCESS_KEY`로 인증된 요청(keyId=null)은 대상에서 제외된다. `api_keys` 행이 없기 때문이다. 마스터 키 레벨 hard gate 적용은 `MEMENTO_SYMBOLIC_HARD_GATE_MASTER` 환경변수 지원이 필요하며 향후 과제로 보류됐다.

## 조회 실패 시 동작

`ApiKeyStore.getSymbolicHardGate()` 조회가 실패하면 예외를 그대로 올리고, 해당 remember에 정책 위반이 있으면 `hardGateLookupFailed` 규칙으로 저장을 거부한다(fail-closed). 위반이 없는 저장은 조회 자체를 하지 않으므로 영향이 없다.

## 캐시 무효화

캐시 TTL은 30초다. 긴급하게 즉시 반영이 필요한 경우 `invalidateHardGateCache(keyId)` 함수를 호출하거나 서버를 재시작한다. 현재 admin 엔드포인트는 제공되지 않으므로 SQL UPDATE 후 최대 30초 대기 또는 재시작이 즉시 반영 경로다.
