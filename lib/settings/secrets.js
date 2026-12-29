/**
 * 설정 비밀값 봉인
 *
 * 관리자 TOTP와 같은 봉인 키(MEMENTO_ADMIN_SEAL_KEY)로 외부 서비스 키를 암호화해 저장한다. 봉인 값은
 * 설정 이름에 묶여 있어 다른 설정의 행으로 옮기면 풀리지 않는다. 화면과 API에는 끝 4자리만 내보낸다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { parseSealKeyRing, sealSecret, unsealSecret } from "../admin/admin-seal.js";

const aadOf = (name) => `server_setting:${name}`;

/**
 * 봉인 키 목록. 키가 없으면 null, 형식이 틀리면 SealKeyError를 던진다.
 *
 * @param {Record<string, string|undefined>} env
 */
export function sealRing(env) {
  const raw = env.MEMENTO_ADMIN_SEAL_KEY;
  return raw && raw.trim() !== "" ? parseSealKeyRing(raw) : null;
}

/** 봉인 키를 쓸 수 있는지. 형식이 틀린 키는 쓸 수 없는 것으로 본다. */
export function canSeal(env) {
  try {
    return sealRing(env) !== null;
  } catch {
    return false;
  }
}

/**
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @param {string} value
 * @returns {string}
 */
export function sealSetting(env, name, value) {
  const ring = sealRing(env);
  if (!ring) throw new Error("MEMENTO_ADMIN_SEAL_KEY가 없어 비밀값을 저장할 수 없다");
  return sealSecret(ring, Buffer.from(value, "utf8"), aadOf(name));
}

/**
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @param {string} sealed
 * @returns {string}
 */
export function openSetting(env, name, sealed) {
  const ring = sealRing(env);
  if (!ring) throw new Error("MEMENTO_ADMIN_SEAL_KEY가 없어 저장된 비밀값을 읽을 수 없다");
  return unsealSecret(ring, sealed, aadOf(name)).toString("utf8");
}

/** 화면에 보일 끝 4자리. 짧은 값은 자릿수를 드러내지 않는다. */
export function secretTail(value) {
  const text = String(value ?? "");
  return text.length >= 12 ? text.slice(-4) : "";
}
