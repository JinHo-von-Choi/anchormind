/**
 * 다른 장비에서 저장한 사실 표시
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 장비가 다르면 같은 프로젝트라도 경로, 포트, 설치 상태가 다르다. 요청한 장비와 파편을 저장한 장비
 * (fragments.observed_device)를 모두 알고 둘이 다르면 fact에 어느 장비의 값인지 단다. 결과를 거르지는 않는다.
 * 장비 이름을 보내지 않는 클라이언트의 요청은 조회도 하지 않는다.
 */

import { getPrimaryPool } from "../../tools/db.js";
import { queryScoped }    from "../../tools/row-scope.js";
import { logWarn }        from "../../logger.js";
import { SCHEMA }         from "../schema.js";

/**
 * @param {Object[]} fragments 응답할 파편(metadata에 device_warning을 단다)
 * @param {string|null|undefined} device 요청한 장비
 */
export async function markOtherDeviceFacts(fragments, device) {
  const facts = device ? fragments.filter((f) => f?.type === "fact" && f.id) : [];
  if (facts.length === 0) return;
  try {
    const { rows } = await queryScoped(getPrimaryPool(),
      `SELECT id, observed_device FROM ${SCHEMA}.fragments
        WHERE id = ANY($1::text[]) AND observed_device IS NOT NULL AND observed_device <> $2`,
      [facts.map((f) => f.id), device]);
    const deviceOf = new Map(rows.map((r) => [r.id, r.observed_device]));
    for (const f of facts) {
      if (!deviceOf.has(f.id)) continue;
      f.metadata = {
        ...(f.metadata ?? {}),
        device_warning: `[DEVICE_SCOPE] 이 fact는 장비 '${deviceOf.get(f.id)}'에서 저장한 값입니다. 지금 장비('${device}')에서 다시 확인하세요.`
      };
    }
  } catch (err) {
    logWarn(`[DeviceBoundary] device lookup failed: ${err.message}`);
  }
}
