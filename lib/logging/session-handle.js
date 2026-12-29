/**
 * 관리 API의 세션 참조값
 *
 * 세션 ID를 알면 그 세션의 요청을 보낼 수 있으므로 관리 API는 세션 ID를 돌려주지 않는다. 대신 세션 ID의
 * HMAC-SHA-256 앞 16자를 싣고, 상세 조회와 회고와 종료 요청도 이 값으로 받는다. 같은 마스터 키를 쓰는 서버는
 * 같은 세션에 같은 참조값을 만든다.
 *
 * 세션 안의 세그먼트 ID(`세션ID#번호`)는 세션 부분만 참조값으로 바꾸고 번호를 남긴다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import crypto from "node:crypto";

import { ACCESS_KEY } from "../config.js";

const HANDLE_CHARS = 16;
const BLOCK_BYTES  = 64;

/** 참조값과 세그먼트 번호 */
const HANDLE_PATTERN = /^[0-9a-f]{16}(#\d+)?$/;

/** 마스터 키에서 이 용도로만 쓰는 키를 따로 만든다 */
const key = crypto.createHmac("sha256", ACCESS_KEY || "memento").update("admin-session-handle").digest();

const digestOf = (id) => crypto.createHmac("sha256", key).update(id).digest("hex").slice(0, HANDLE_CHARS);

/**
 * @param {string|null|undefined} sessionId 세션 ID 또는 세그먼트 ID
 * @returns {string|null}
 */
export function sessionHandle(sessionId) {
  if (!sessionId) return null;
  const text = String(sessionId);
  const cut  = text.indexOf("#");
  return cut === -1 ? digestOf(text) : digestOf(text.slice(0, cut)) + text.slice(cut);
}

/**
 * @param {unknown} value
 * @returns {boolean} 참조값 형식이면 true
 */
export const isSessionHandle = (value) => typeof value === "string" && HANDLE_PATTERN.test(value);

/** HMAC의 안쪽과 바깥쪽 블록. DB가 저장된 세션 ID로 같은 참조값을 계산할 때 쓴다. */
const pad = (byte) => {
  const block = Buffer.alloc(BLOCK_BYTES, byte);
  for (let i = 0; i < key.length; i++) block[i] ^= key[i];
  return block;
};
const INNER_PAD = pad(0x36);
const OUTER_PAD = pad(0x5c);

/**
 * 열에 저장된 세션 ID의 참조값을 계산하는 SQL 식.
 *
 * @param {string} column
 * @param {Array}  params 바인딩 배열(in-place로 push된다)
 * @returns {string}
 */
export function sessionHandleSql(column, params) {
  params.push(OUTER_PAD, INNER_PAD);
  const outer = `$${params.length - 1}::bytea`;
  const inner = `$${params.length}::bytea`;
  const base  = `split_part(${column}, '#', 1)`;
  return `(left(encode(sha256(${outer} || sha256(${inner} || convert_to(${base}, 'UTF8'))), 'hex'), ${HANDLE_CHARS})`
    + ` || substr(${column}, length(${base}) + 1))`;
}
