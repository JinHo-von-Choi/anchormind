/**
 * Sliding Window Rate Limiter (in-process)
 * IP 기반 또는 API 키 기반으로 사용 가능한 범용 구현.
 *
 * 작성자: 최진호
 * 작성일: 2026-03-08
 * 수정일: 2026-03-29 (API 키별 rate limiting 지원)
 *
 * 상태는 프로세스 메모리에 있다. 인스턴스를 여러 개 띄우면 실제 허용량이 인스턴스 수만큼 늘어난다.
 */

/** 버킷 수 상한. 상한에 이르면 창이 지난 버킷만 지우고, 자리가 없으면 새 키를 거부한다. */
const DEFAULT_MAX_KEYS = 100_000;

/** 상한에 이르렀을 때 전체 순회 정리의 최소 간격 */
const PRUNE_INTERVAL_MS = 1_000;

/** IP당 동시에 진행할 수 있는 인증 전 키 조회 수 */
const DEFAULT_PRE_AUTH_CONCURRENCY = 4;

/**
 * 키별 동시 진행 수 제한. 진행 중인 항목만 맵에 두므로 크기는 동시 요청 수로 묶인다.
 */
export class InflightLimiter {
  /**
   * @param {{ perKey?: number, maxKeys?: number }} [opts]
   */
  constructor({ perKey = DEFAULT_PRE_AUTH_CONCURRENCY, maxKeys = DEFAULT_MAX_KEYS } = {}) {
    this.perKey   = perKey;
    this.maxKeys  = maxKeys;
    this._counts  = new Map();
  }

  /**
   * 자리를 하나 얻는다. 키의 동시 진행 수가 상한이거나 키 수가 상한이면 null이다.
   *
   * @param {string} key
   * @returns {(() => void)|null} 자리를 돌려주는 함수. 여러 번 불러도 한 번만 돌려준다
   */
  acquire(key) {
    const current = this._counts.get(key) ?? 0;
    if (current >= this.perKey) return null;
    if (current === 0 && this._counts.size >= this.maxKeys) return null;
    this._counts.set(key, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this._counts.get(key) ?? 1) - 1;
      if (left <= 0) this._counts.delete(key);
      else this._counts.set(key, left);
    };
  }

  get size() {
    return this._counts.size;
  }
}

export class RateLimiter {
  /**
   * @param {{ windowMs: number, maxRequests: number }} opts
   */
  constructor({ windowMs = 60_000, maxRequests = 120, maxKeys = DEFAULT_MAX_KEYS } = {}) {
    this.windowMs    = windowMs;
    this.maxRequests = maxRequests;
    this.maxKeys     = maxKeys;
    this._buckets    = new Map();
    this._lastPruneAt = 0;
  }

  /**
   * 버킷 수가 상한에 이르렀을 때 새 키를 받을 자리를 만든다. 창이 지나 비는 버킷만 지우고,
   * 아직 기록이 남은 버킷(차단 중인 버킷 포함)은 지우지 않는다. 전체 순회는 초당 한 번까지만 한다.
   *
   * @param {number} now
   * @returns {boolean} 새 키를 받을 자리가 있으면 true
   */
  _makeRoom(now) {
    if (this._buckets.size < this.maxKeys) return true;
    if (now - this._lastPruneAt >= PRUNE_INTERVAL_MS) {
      this._lastPruneAt = now;
      this.cleanup();
    }
    return this._buckets.size < this.maxKeys;
  }

  /**
   * @param {string} key  rate limit 기준 키 (예: `ip:1.2.3.4` 또는 `key:abc123`)
   * @returns {boolean}
   */
  allow(key) {
    const now    = Date.now();
    const cutoff = now - this.windowMs;
    let   hits   = this._buckets.get(key);

    if (!hits) {
      /** 상한에 이르면 새 키는 거부한다. 기존 버킷을 밀어내면 차단된 키가 풀린다. */
      if (!this._makeRoom(now)) return false;
      hits       = [];
      this._buckets.set(key, hits);
    }

    while (hits.length > 0 && hits[0] <= cutoff) {
      hits.shift();
    }

    if (hits.length >= this.maxRequests) {
      return false;
    }

    hits.push(now);
    return true;
  }

  /**
   * 요청을 기록하지 않고 지금 하나를 더 받을 수 있는지 본다.
   *
   * @param {string} key
   * @returns {boolean}
   */
  peek(key) {
    const hits = this._buckets.get(key);
    if (!hits) return true;
    const cutoff = Date.now() - this.windowMs;
    let   live   = 0;
    for (const t of hits) if (t > cutoff) live++;
    return live < this.maxRequests;
  }

  cleanup() {
    const cutoff = Date.now() - this.windowMs;
    for (const [key, hits] of this._buckets) {
      while (hits.length > 0 && hits[0] <= cutoff) {
        hits.shift();
      }
      if (hits.length === 0) {
        this._buckets.delete(key);
      }
    }
  }

  get size() {
    return this._buckets.size;
  }

  destroy() {
    this._buckets.clear();
  }
}

/**
 * IP 및 API 키 이중 Rate Limiter.
 * keyId가 있으면 키 기반 limit 적용, 없으면 IP 기반 limit fallback.
 */
export class DualRateLimiter {
  /**
   * @param {{ windowMs: number, perIp: number, perKey: number }} opts
   */
  constructor({ windowMs = 60_000, perIp = 30, perKey = 100, maxKeys = DEFAULT_MAX_KEYS, preAuthConcurrency = DEFAULT_PRE_AUTH_CONCURRENCY } = {}) {
    this._ipLimiter  = new RateLimiter({ windowMs, maxRequests: perIp, maxKeys });
    this._keyLimiter = new RateLimiter({ windowMs, maxRequests: perKey, maxKeys });
    this._preAuth    = new InflightLimiter({ perKey: preAuthConcurrency, maxKeys });
    this.windowMs    = windowMs;
  }

  /**
   * 인증 전 키 조회 자리를 하나 얻는다. 같은 IP에서 동시에 진행 중인 조회가 상한에 이르면 null이다.
   * 받은 함수는 조회가 끝나면 한 번 부른다.
   *
   * @param {string} clientIp
   * @returns {(() => void)|null}
   */
  acquirePreAuth(clientIp) {
    return this._preAuth.acquire(`ip:${clientIp}`);
  }

  /**
   * @param {string}      clientIp
   * @param {string|null} [keyId=null]  인증된 API 키 ID (없으면 IP fallback)
   * @returns {boolean}
   */
  allow(clientIp, keyId = null) {
    if (keyId) {
      return this._keyLimiter.allow(`key:${keyId}`);
    }
    return this._ipLimiter.allow(`ip:${clientIp}`);
  }

  cleanup() {
    this._ipLimiter.cleanup();
    this._keyLimiter.cleanup();
  }

  get size() {
    return this._ipLimiter.size + this._keyLimiter.size;
  }

  destroy() {
    this._ipLimiter.destroy();
    this._keyLimiter.destroy();
  }
}
