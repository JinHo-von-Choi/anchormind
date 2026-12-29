/**
 * .env 파일의 값 바꾸기
 *
 * 있는 줄은 그 자리에서 바꾸고 없는 이름은 끝에 더한다. 다른 줄과 주석은 그대로 둔다. 임시 파일에 쓰고 이름을
 * 바꾸므로 중간에 멈춰도 반쯤 쓴 파일이 남지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import fs from "node:fs";
import path from "node:path";

/** 공백이나 #이 있는 값은 따옴표로 감싼다. */
function quoted(value) {
  if (/^[\w./:@%+=,~-]*$/.test(value)) return value;
  if (/['\n]/.test(value)) throw new Error(".env에 적을 수 없는 문자가 있다");
  return `'${value}'`;
}

/**
 * @param {string} file
 * @param {Record<string, string>} values
 */
export function updateEnvFile(file, values) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : path.resolve(file);
  const lines  = fs.existsSync(target) ? fs.readFileSync(target, "utf8").replace(/\n$/, "").split("\n") : [];
  const left   = new Map(Object.entries(values));
  const next   = [];
  for (const line of lines) {
    const name = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(line)?.[1];
    if (name === undefined || !Object.hasOwn(values, name)) next.push(line);
    else if (left.has(name)) {
      next.push(`${name}=${quoted(left.get(name))}`);
      left.delete(name);
    }
  }
  for (const [name, value] of left) next.push(`${name}=${quoted(value)}`);
  const temp = `${target}.${process.pid}.tmp`;
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
  fs.writeFileSync(temp, `${next.join("\n")}\n`, { mode });
  fs.renameSync(temp, target);
  return target;
}
