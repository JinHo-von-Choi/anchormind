/**
 * Admin 로그 뷰어 핸들러
 *
 * 작성자: 최진호
 * 작성일: 2026-03-27
 */

import fs   from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { LOG_DIR }     from "../config.js";
import { logError }    from "../logger.js";
import { ADMIN_BASE }  from "./admin-auth.js";
import { ignoreError } from "../ignored-errors.js";

const LOG_FILE_RE   = /^(\w+)-(\d{4}-\d{2}-\d{2})\.log$/;
const LOG_LINE_RE   = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) \[(\w+)\]: (.*)$/;
const RESOLVED_LOG_DIR = path.resolve(LOG_DIR);

/**
 * 로그 파일 이름에 들어가는 날짜(YYYY-MM-DD). 로그 로테이션이 서버 현지 시간으로 파일 이름을 지으므로 같은 기준을 쓴다.
 *
 * @param {Date} now
 * @returns {string}
 */
function localDateStamp(now) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 파일 정보를 읽는다. 목록을 읽은 뒤 로테이션으로 지워진 파일이면 null이다.
 *
 * @param {string} filePath
 * @returns {fs.Stats|null}
 */
function statIfPresent(filePath) {
  try {
    return fs.statSync(filePath);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

/**
 * 오늘 로그 파일을 읽은 위치. 다음 요청은 늘어난 부분만 읽어 합계에 더한다.
 * 파일 식별자(dev, ino)가 바뀌거나 크기가 줄면 로테이션으로 보고 처음부터 다시 센다.
 * 키는 파일 경로이고, 날짜가 바뀌면 지난 파일 항목은 지운다.
 */
const _scanState = new Map();
const READ_CHUNK = 256 * 1024;

/** 요청이 겹쳐도 같은 구간을 두 번 세지 않도록 통계 계산을 한 줄로 세운다. */
let _statsQueue = Promise.resolve();

/**
 * 파일에서 지난번 뒤에 덧붙은 줄만 읽어 onLine에 넘긴다. 파일이 없으면 null이다.
 *
 * @param {string} filePath
 * @param {() => object} initial - 처음부터 셀 때 쓸 누적 상태
 * @param {(acc: object, line: string) => void} onLine
 * @returns {Promise<object|null>} 누적 상태
 */
async function scanAppended(filePath, initial, onLine) {
  let handle;
  try {
    handle = await fs.promises.open(filePath, "r");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  try {
    const stat = await handle.stat();
    let state  = _scanState.get(filePath);
    if (!state || state.dev !== stat.dev || state.ino !== stat.ino || stat.size < state.offset) {
      state = { dev: stat.dev, ino: stat.ino, offset: 0, decoder: new StringDecoder("utf8"), carry: "", acc: initial() };
      _scanState.set(filePath, state);
    }
    const buf = Buffer.alloc(Math.min(READ_CHUNK, Math.max(stat.size - state.offset, 1)));
    while (state.offset < stat.size) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, stat.size - state.offset), state.offset);
      if (bytesRead === 0) break;
      state.offset += bytesRead;
      const lines = (state.carry + state.decoder.write(buf.subarray(0, bytesRead))).split("\n");
      state.carry = lines.pop();
      for (const line of lines) if (line.length > 0) onLine(state.acc, line);
    }
    return state.acc;
  } finally {
    await handle.close();
  }
}

/** 오늘 파일이 아닌 항목을 지운다. */
function forgetOtherFiles(keep) {
  for (const key of _scanState.keys()) if (!keep.includes(key)) _scanState.delete(key);
}

/**
 * 로그 디렉터리의 파일 수, 크기, 날짜 범위와 오늘 로그의 레벨별 건수, 최근 오류 10건을 모은다.
 * 오늘 로그는 지난 요청 뒤에 덧붙은 부분만 읽는다.
 *
 * @param {string} logDir
 * @param {Date}   [now=new Date()]
 * @returns {Promise<{ today: Record<string, number>, recentErrors: Array<{timestamp: string, message: string}>,
 *             fileCount: number, totalSizeBytes: number, oldestFile: string|null, newestFile: string|null }>}
 */
export function readLogStats(logDir, now = new Date()) {
  const run = _statsQueue.then(() => collectLogStats(logDir, now));
  _statsQueue = run.catch(ignoreError("admin.log_stats_queue"));
  return run;
}

async function collectLogStats(logDir, now) {
  const entries        = await fs.promises.readdir(logDir);
  const dates          = [];
  let   totalSizeBytes = 0;

  for (const name of entries) {
    const m = name.match(LOG_FILE_RE);
    if (!m) continue;
    const stat = statIfPresent(path.join(logDir, name));
    if (!stat) continue;
    totalSizeBytes += stat.size;
    dates.push(m[2]);
  }

  dates.sort();

  const today        = localDateStamp(now);
  const combinedPath = path.join(logDir, `combined-${today}.log`);
  const errorPath    = path.join(logDir, `error-${today}.log`);
  forgetOtherFiles([combinedPath, errorPath]);

  const counts = await scanAppended(combinedPath, () => ({ info: 0, warn: 0, error: 0, debug: 0 }), (acc, line) => {
    const m = line.match(LOG_LINE_RE);
    if (m && Object.hasOwn(acc, m[2])) acc[m[2]]++;
  });

  const errors = await scanAppended(errorPath, () => ({ recent: [] }), (acc, line) => {
    const m = line.match(LOG_LINE_RE);
    if (!m) return;
    acc.recent.push({ timestamp: m[1], message: m[3] });
    if (acc.recent.length > 10) acc.recent.shift();
  });

  return {
    today     : { ...(counts ?? { info: 0, warn: 0, error: 0, debug: 0 }) },
    recentErrors: errors ? errors.recent.slice() : [],
    fileCount : dates.length,
    totalSizeBytes,
    oldestFile: dates[0] ?? null,
    newestFile: dates[dates.length - 1] ?? null
  };
}

/**
 * /logs/* 핸들러
 * @returns {boolean} 처리 여부
 */
export async function handleLogs(req, res, url) {
  /** GET /logs/files */
  if (req.method === "GET" && url.pathname === `${ADMIN_BASE}/logs/files`) {
    try {
      const resolvedLogDir = RESOLVED_LOG_DIR;
      const entries        = fs.readdirSync(resolvedLogDir);
      const files          = [];
      let   totalSize      = 0;

      for (const name of entries) {
        if (!name.endsWith(".log")) continue;
        const m = name.match(LOG_FILE_RE);
        if (!m) continue;
        const stat = statIfPresent(path.join(resolvedLogDir, name));
        if (!stat) continue;
        files.push({ name, type: m[1], date: m[2], size: stat.size });
        totalSize += stat.size;
      }

      files.sort((a, b) => b.date.localeCompare(a.date));

      res.statusCode = 200;
      res.end(JSON.stringify({ files, totalSize, logDir: LOG_DIR }));
    } catch (err) {
      logError("[Admin] /logs/files error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "Internal error" }));
    }
    return true;
  }

  /** GET /logs/read?file=...&tail=200&level=...&search=... */
  if (req.method === "GET" && url.pathname === `${ADMIN_BASE}/logs/read`) {
    try {
      const fileParam = url.searchParams.get("file");
      if (!fileParam) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "file parameter is required" }));
        return true;
      }

      const basename    = path.basename(fileParam);
      const filePath    = path.join(RESOLVED_LOG_DIR, basename);

      if (!filePath.startsWith(RESOLVED_LOG_DIR + path.sep) && filePath !== RESOLVED_LOG_DIR) {
        res.statusCode = 403;
        res.end(JSON.stringify({ error: "Forbidden" }));
        return true;
      }
      if (!basename.endsWith(".log")) {
        res.statusCode = 403;
        res.end(JSON.stringify({ error: "Only .log files allowed" }));
        return true;
      }

      if (!fs.existsSync(filePath)) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "File not found" }));
        return true;
      }

      const rawTail    = parseInt(url.searchParams.get("tail") ?? "200", 10);
      const tail       = Math.min(1000, Math.max(1, Number.isNaN(rawTail) ? 200 : rawTail));
      const levelParam = url.searchParams.get("level")?.toLowerCase() ?? null;
      const search     = url.searchParams.get("search") ?? null;

      /** 파일 끝에서 tail 줄만 읽기 (대용량 파일 대응) */
      const CHUNK = 64 * 1024;
      const fd    = fs.openSync(filePath, "r");
      const fstat = fs.fstatSync(fd);
      let collected = "";
      let pos       = fstat.size;

      while (pos > 0) {
        const readSize = Math.min(CHUNK, pos);
        pos -= readSize;
        const buf = Buffer.alloc(readSize);
        fs.readSync(fd, buf, 0, readSize, pos);
        collected = buf.toString("utf-8") + collected;
        const lineCount = collected.split("\n").filter(l => l.length > 0).length;
        if (lineCount >= tail + 10) break;
      }
      fs.closeSync(fd);

      const rawLines  = collected.split("\n").filter(l => l.length > 0);
      const tailLines = rawLines.slice(-tail);

      /** 파싱: 정규식 비매칭 줄은 이전 항목의 message에 이어붙임 */
      const parsed = [];
      for (const line of tailLines) {
        const m = line.match(LOG_LINE_RE);
        if (m) {
          parsed.push({ timestamp: m[1], level: m[2], message: m[3] });
        } else if (parsed.length > 0) {
          parsed[parsed.length - 1].message += "\n" + line;
        }
      }

      const total = parsed.length;
      let filtered = parsed;

      if (levelParam) {
        filtered = filtered.filter(e => e.level === levelParam);
      }
      if (search) {
        const lower = search.toLowerCase();
        filtered = filtered.filter(e => e.message.toLowerCase().includes(lower));
      }

      res.statusCode = 200;
      res.end(JSON.stringify({
        file:     basename,
        lines:    filtered,
        total,
        filtered: filtered.length
      }));
    } catch (err) {
      logError("[Admin] /logs/read error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "Internal error" }));
    }
    return true;
  }

  /** GET /logs/stats */
  if (req.method === "GET" && url.pathname === `${ADMIN_BASE}/logs/stats`) {
    try {
      res.statusCode = 200;
      res.end(JSON.stringify(await readLogStats(RESOLVED_LOG_DIR)));
    } catch (err) {
      logError("[Admin] /logs/stats error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "Internal error" }));
    }
    return true;
  }

  return false;
}
