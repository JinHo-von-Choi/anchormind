/**
 * 주소 대역(CIDR) 해석과 판정
 *
 * 작성자: 최진호
 * 작성일: 2026-11-30
 *
 * 키 허용 대역(lib/admin/key-cidr.js)과 신뢰 프록시 목록(lib/http/helpers.js)이 같이 쓴다.
 * node:net만 쓰므로 설정 모듈에서도 가져올 수 있다.
 */

import net from "node:net";

/** 대역 표기 한 항목의 길이 상한(IPv6 주소 45자 + "/128") */
const MAX_CIDR_TEXT = 49;

const PREFIX_PATTERN = /^(0|[1-9]\d{0,2})$/;
const MAPPED_V4      = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/**
 * 대역 표기 한 항목을 읽는다. 접두 길이가 없으면 단일 주소(/32, /128)다.
 *
 * @param {unknown} text
 * @returns {{ address: string, prefix: number, family: "ipv4"|"ipv6" }|null}
 */
export function parseCidr(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CIDR_TEXT) return null;

  const slash   = trimmed.indexOf("/");
  const address = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const version = address.includes("%") ? 0 : net.isIP(address);
  if (version === 0) return null;

  const family = version === 4 ? "ipv4" : "ipv6";
  const max    = version === 4 ? 32 : 128;
  if (slash === -1) return { address, prefix: max, family };

  const prefixText = trimmed.slice(slash + 1);
  if (!PREFIX_PATTERN.test(prefixText)) return null;
  const prefix = Number(prefixText);
  return prefix <= max ? { address, prefix, family } : null;
}

/**
 * 요청 주소를 판정용 주소로 바꾼다. IPv4 매핑 IPv6 주소(::ffff:a.b.c.d)는 IPv4 주소로 본다.
 * 영역 표기(%)가 있거나 IP 주소가 아니면 null이다.
 *
 * @param {unknown} ip
 * @returns {{ address: string, family: "ipv4"|"ipv6" }|null}
 */
export function normalizeClientAddress(ip) {
  if (typeof ip !== "string" || ip.length === 0 || ip.includes("%")) return null;
  const mapped  = MAPPED_V4.exec(ip);
  const text    = mapped ? mapped[1] : ip;
  const version = net.isIP(text);
  if (version === 0) return null;
  return { address: text, family: version === 4 ? "ipv4" : "ipv6" };
}

/**
 * 대역 목록을 BlockList로 만든다. 항목 하나라도 잘못되면 null이다.
 *
 * @param {unknown[]} list
 * @returns {net.BlockList|null}
 */
export function compileCidrList(list) {
  const blockList = new net.BlockList();
  for (const entry of list) {
    const cidr = parseCidr(entry);
    if (!cidr) return null;
    blockList.addSubnet(cidr.address, cidr.prefix, cidr.family);
  }
  return blockList;
}

/**
 * 주소가 목록의 대역 하나에 드는지 본다. 주소로 읽을 수 없으면 false다.
 *
 * @param {net.BlockList} blockList
 * @param {unknown} ip
 * @returns {boolean}
 */
export function addressInList(blockList, ip) {
  const client = normalizeClientAddress(ip);
  return client !== null && blockList.check(client.address, client.family);
}
