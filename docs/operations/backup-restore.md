# 백업과 복구

기억은 모두 PostgreSQL에 있다. 날마다 백업하고 백업으로 실제 복구가 되는지 분기마다 확인한다. `export` 명령이 만드는 JSONL에는 기억의 일부 열만 들어 있고 링크, 버전, API 키, 마이그레이션 이력이 빠지므로 백업을 대신하지 못한다.

백업 파일에는 기억 원문이 그대로 들어 있다. 저장 위치의 권한과 암호화도 함께 관리한다.

| 하려는 일 | 볼 곳 |
|-|-|
| 매일 백업하기 | [백업하기](#백업하기) |
| 업그레이드 직전에 백업하기 | [마이그레이션 전 백업](#마이그레이션-전-백업) |
| 백업으로 복구가 되는지 확인하기 | [복구 훈련](#복구-훈련) |
| 새 서버에 전체를 복구하기 | [전체 복구 절차](#전체-복구-절차) |
| 잘못 지운 기억 몇 건을 되살리기 | [단일 파편 복구](#단일-파편-복구) |

## 백업하기

`pg_dump`, `pg_restore`, `psql`, `pg_dumpall`, `sha256sum`, `flock`, `node`가 PATH에 있어야 한다. `pg_dump`의 주 버전은 서버와 같거나 높아야 한다. 낮으면 맞는 버전의 디렉터리를 PATH 앞에 둔다(예: `PATH=/usr/lib/postgresql/16/bin:$PATH`).

```bash
export PGHOST=<호스트> PGPORT=<포트> PGUSER=<계정> PGDATABASE=<DB>
scripts/ops/backup.sh --dry-run   # 만들 파일과 지울 파일만 보기
scripts/ops/backup.sh             # 백업
```

- 계정은 `agent_memory` 표의 소유자이거나 `BYPASSRLS` 속성이 있어야 한다. 다른 계정은 행 수준 보안 때문에 일부 행만 볼 수 있어서 `pg_dump`가 오류로 멈춘다. `anchormind db separate-role`로 만든 서버 계정도 여기에 해당한다.
- `.env`는 읽지 않는다. 비밀번호는 `~/.pgpass`(권한 600)에 두거나 `PGPASSWORD`로 준다. 인자로는 받지 않으며 `--dbname`에 접속 문자열을 넣으면 비밀번호가 프로세스 목록에 보이므로 거부한다.

| 인자 | 환경 변수 | 설명 |
|-|-|-|
| `--dir DIR` | `MEMENTO_BACKUP_DIR` | 저장 위치. 기본은 `$XDG_STATE_HOME/memento-mcp/backups`, 없으면 `$HOME/.local/state/memento-mcp/backups` |
| `--keep N` | `MEMENTO_BACKUP_KEEP_DAYS` | 보관할 날짜 수. 1~9999, 기본 14 |
| `--host`, `--port`, `--user`, `--dbname` | `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE` | 접속 대상. 둘 다 있으면 인자를 쓴다 |
| `--label NAME` | | 이름 끝에 `-NAME`을 붙이고 자동으로 지우지 않는다. 소문자, 숫자, 하이픈으로 32자까지 |
| `--prune-labelled DAYS` | | 라벨을 붙인 백업 가운데 DAYS일보다 오래된 것을 지운다. 1~9999 |
| `--allow-open-dir` | | 다른 사용자가 접근할 수 있는 저장 위치를 허용한다 |
| `--no-roles` | | DB 계정 정의를 백업하지 않는다 |
| `--dry-run` | | 접속하지 않고 할 일만 출력한다 |

한 번 실행하면 저장 위치에 파일 네 개가 생긴다. 표별 행 수는 덤프와 같은 시점에서 세므로 저장이 계속되는 동안 백업해도 서로 맞는다.

| 파일 | 내용 |
|-|-|
| `memento-<UTC 시각>[-<라벨>].dump` | `agent_memory` 스키마의 덤프. 이 이름의 파일이 있으면 덤프가 끝까지 만들어진 것이다 |
| `memento-<UTC 시각>[-<라벨>].dump.sha256` | 체크섬 |
| `memento-<UTC 시각>[-<라벨>].counts.json` | 표별 행 수, 마지막 마이그레이션, 벡터 색인 수 |
| `memento-<UTC 시각>[-<라벨>].roles.sql` | DB 계정의 속성과 소속. 비밀번호는 없다 |

| 종료 코드 | 뜻 |
|-|-|
| 0 | 성공 |
| 1 | 실패. 만들다 만 파일은 지우고 옛 백업은 지우지 않는다 |
| 2 | 인자가 잘못됐거나 저장 위치를 쓸 수 없다 |
| 3 | 덤프는 만들었지만 계정 정의를 백업하지 못했다 |

### 매일 실행하기

cron에 넣는 예다. 로그 파일도 다른 사용자가 읽지 못하도록 `umask`를 앞에 둔다.

```
17 3 * * * umask 077; PGHOST=<호스트> PGPORT=<포트> PGUSER=<계정> PGDATABASE=<DB> PGPASSFILE=$HOME/.pgpass MEMENTO_BACKUP_DIR=<위치> <저장소 경로>/scripts/ops/backup.sh >> <위치>/backup.log 2>&1
```

종료 코드가 0이 아니면 알림이 오게 한다. 하루 한 번 백업하면 사고가 났을 때 최대 24시간의 기억이 없어질 수 있다. 백업이 조용히 멈추면 이 시간이 계속 늘어난다.

### 보관

같은 날(UTC) 여러 번 백업하면 가장 늦은 것만 남기고 최근 `--keep`일치를 보관한다. 방금 만든 백업과 라벨을 붙인 백업은 지우지 않는다. 이름이 `memento-<시각>[-<라벨>]` 형식이 아닌 파일은 건드리지 않는다.

### 저장 위치

백업 전용 디렉터리를 쓴다. 스크립트가 만드는 디렉터리는 권한 700, 파일은 600이다. 다음 위치는 종료 코드 2로 거부한다.

- 저장소 안, 파일 시스템 루트, 홈 디렉터리 자체
- 그룹이나 다른 사용자가 접근할 수 있는 디렉터리. `--allow-open-dir`로 허용할 수 있지만 `/tmp` 같은 공용 디렉터리에는 쓰지 않는다. 다른 사용자가 백업 파일을 바꿔치기할 수 있다.
- 백업 이름과 같은 심볼릭 링크가 있는 디렉터리. 링크를 치우고 다시 실행한다.

같은 위치에서 백업이 이미 실행 중이면 두 번째 실행은 거부한다.

### DB가 컨테이너에만 있을 때

이 장비에 맞는 버전의 `pg_dump`를 설치할 수 없으면 컨테이너 안의 것으로 덤프를 만든다. 체크섬과 행 수 파일이 없어서 [복구 훈련](#복구-훈련)에는 쓸 수 없다.

```bash
docker exec -e PGPASSWORD <컨테이너> pg_dump -U <사용자> -Fc --schema=agent_memory <DB> > memento-manual.dump
```

## 마이그레이션 전 백업

DB 구조를 바꾸는 업그레이드는 직전에 백업한다. 백업이 없으면 마이그레이션을 실행하지 않는다.

1. `scripts/ops/backup.sh --label pre-migration`을 실행한다. 종료 코드가 0이고 `written:` 네 줄이 나왔는지 본다.
2. `npm run migrate`를 실행한다.

라벨을 붙이는 이유는 그날 저녁의 일일 백업에 밀려 지워지지 않게 하려는 것이다. 업그레이드가 안정된 뒤 `--prune-labelled <일수>`를 준 백업을 실행하면 오래된 것이 지워진다.

## 암호화

1. 저장 위치를 LUKS 같은 암호화 볼륨에 둔다. 백업 스크립트를 그대로 쓸 수 있어 가장 간단하다.
2. 다른 장비로 보내는 사본은 보내기 전에 gpg로 암호화한다. 이 장비에는 공개키만 두고 개인키는 다른 곳에 둔다.

```bash
set -o pipefail
latest=$(ls -1 "$MEMENTO_BACKUP_DIR"/memento-*.dump | tail -1)
gpg --batch --trust-model always --encrypt --recipient <키 ID> --output - "$latest" \
  | ssh <백업 호스트> 'umask 077; cat > <원격 위치>/'"$(basename "$latest").gpg"
```

`set -o pipefail`이 없으면 gpg가 실패해도 성공으로 끝나고 빈 파일이 남는다. `--trust-model always`는 직접 확인한 공개키에만 쓴다. 보낸 뒤에는 원격 파일의 크기와 복호화되는지를 확인한다. `.gpg` 사본은 스크립트가 지우지 않으므로 원격에서 따로 지운다.

복구할 때는 개인키가 있는 곳에서 푼다. `.dump.sha256`은 복호화한 파일로 확인한다.

```bash
umask 077
gpg --decrypt memento-<시각>.dump.gpg > memento-<시각>.dump
```

### 비밀 값과 봉인 키

백업에는 API 키와 관리자 비밀번호의 해시, 봉인된 TOTP 비밀, 관리자 화면에서 저장한 봉인된 설정값도 들어 있다. 봉인된 값을 풀려면 `MEMENTO_ADMIN_SEAL_KEY`가 필요하므로 이 키를 백업과 다른 곳에 따로 보관한다. 키를 잃으면 복구한 뒤 `anchormind admin recover --user <계정> --confirm`으로 그 계정의 TOTP를 초기화하고 다시 등록한다. 이 명령의 접속 대상도 `PGHOST` 등 PG 환경 변수로 준다.

## 복구 훈련

백업이 실제로 복구되고 원본과 행 수가 같은지 확인한다. 분기에 한 번 이상, 그리고 백업 방법을 바꾼 직후에 한다.

1. 시험용 DB를 띄운다.
   ```bash
   docker compose -f docker-compose.test.yml up -d postgres-test
   pg_isready -h localhost -p 35433
   ```
2. 가장 최근 백업으로 실행한다.
   ```bash
   node scripts/ops/restore-verify.mjs --dump <저장 위치>/memento-<시각>.dump
   ```
3. 종료 코드가 0이고 보고의 `ok`가 `true`인지 본다.
4. 덤프 크기와 `restoreMs`를 적어 둔다. 덤프가 커질수록 복구가 오래 걸리므로 실제 사고 때 걸릴 시간을 이 값으로 가늠한다. 목표는 2시간이다.
5. `cleanup.dropped`가 `true`인지 본다. 시험용 DB에 기억 원문이 올라갔으므로 더 쓰지 않을 컨테이너는 볼륨까지 지운다.

실패하면 원인을 고치고 같은 백업으로 다시 실행한다.

| 인자 | 설명 |
|-|-|
| `--dump <파일>` | 확인할 덤프 |
| `--manifest <파일>` | 비교할 행 수 파일. 기본은 덤프와 이름이 같은 `.counts.json` |
| `--keep` | 복구한 DB를 지우지 않고 이름을 보고에 남긴다 |

명령은 체크섬을 확인하고 임시 DB(`dbl_<pid>_<hex8>`)를 만들어 복원하고 행 수를 비교한 뒤 임시 DB를 지운다. 종료 코드는 0(일치), 1(불일치 또는 실패), 2(인자나 접속 대상 거부)다.

```json
{
  "ok": true,
  "dump": "memento-<시각>.dump",
  "target": { "host": "localhost", "port": 35433, "database": "dbl_<pid>_<hex8>", "kept": false },
  "checksum": { "status": "verified" },
  "restoreMs": 413,
  "comparison": {
    "ok": true,
    "tables": [{ "name": "fragments", "source": 60, "restored": 60, "equal": true }],
    "missingRequired": [],
    "schemaMigrations": { "source": "migration-103-...", "restored": "migration-103-...", "equal": true },
    "hnsw": { "source": { "total": 3, "valid": 3 }, "restored": { "total": 3, "valid": 3 }, "equal": true, "allValid": true }
  },
  "cleanup": { "dropped": true }
}
```

`ok`가 `false`면 `comparison`에서 어긋난 항목을 찾는다. 행 수가 다른 표는 `equal: false`, 없는 표는 `missingRequired`, 만들다 실패한 벡터 색인은 `hnsw.allValid: false`로 나온다.

운영 DB를 덮어쓰지 않도록 접속 대상을 제한한다. 로컬(`localhost`, `127.0.0.1`, `::1`)의 35433 포트에 사용자 `memento`, 비밀번호 `memento_test`로만 접속하고 다른 대상은 연결하기 전에 거부한다. 값은 `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`에서 읽고 비어 있으면 위 값을 쓴다. 다른 시험용 서버를 쓰려면 `DB_LANE_SERVER_ALLOW=<host:port>`로 한 곳을 허용한다.

## 전체 복구 절차

새 서버에 전체를 복구하는 순서다.

1. PostgreSQL을 준비하고 `psql -f memento-<시각>.roles.sql`로 계정을 만든다. `psql`은 덤프를 만든 `pg_dumpall`과 같은 주 버전을 쓴다. 비밀번호는 들어 있지 않으므로 직접 정한다.
2. 데이터베이스를 만들고 확장을 설치한다.
   ```sql
   CREATE EXTENSION vector;
   CREATE EXTENSION pg_trgm;
   ```
3. 복원한다. `--no-owner`를 주지 않아야 표의 소유자가 유지된다.
   ```bash
   pg_restore --exit-on-error --dbname=<DB> memento-<시각>.dump
   ```
4. `.env`의 접속 정보와 `MEMENTO_ADMIN_SEAL_KEY`를 맞추고 `npm run migrate`를 실행한다. 백업 뒤에 나온 마이그레이션이 있으면 이때 적용된다.
5. 서버를 시작하고 `anchormind health`와 `anchormind audit verify`(감사 기록이 바뀌지 않았는지)를 확인한다.

복구 훈련은 2번과 3번만 확인한다. 계정과 소유자를 옮기는 1번은 실제 복구 전에 따로 한 번 해 본다.

## 삭제한 데이터의 보존

`forget`으로 지우거나 기간이 지나 지워진 기억도 그 전에 만든 백업에는 남아 있다.

| 백업 | 지워지는 때 |
|-|-|
| 일일 백업 | 보관 일수(기본 14일)가 지났을 때 |
| 라벨을 붙인 백업 | `--prune-labelled`로 지울 때 |
| 다른 장비로 보낸 사본, 시험용 DB의 복구본 | 직접 지울 때 |

삭제 요청을 받으면 그 기억이 들어 있는 백업과 사본을 찾아 파일째 지우고, 남아 있는 기간을 요청자에게 알린다. 백업 파일에서 행 하나만 지울 수는 없다.

삭제한 기억의 id는 DB에 남지 않는다. 그래서 `forget`한 id를 한 줄에 하나씩 적은 파일을 DB 밖에 따로 둔다. 아래 단일 파편 복구는 이 목록이 있어야 할 수 있다.

기억을 지우면 사건 기록(`case_events`)의 요약도 `[삭제됨]`으로 바뀐다(`MEMENTO_FORGET_CASCADE=on`, 기본값). 이 값을 끈 동안 지웠거나 기간이 지나 지워진 기억의 요약은 `scripts/purge-orphan-case-summaries.js`로 바꾼다. 옵션 없이 실행하면 건수만 보여 주고 `--execute --i-have-a-backup`으로 적용한다.

## 단일 파편 복구

잘못 지운 기억 몇 건을 백업에서 id로 골라 되살린다. 운영 DB에 덤프를 통째로 덮어쓰지 않는다. 휴지통에 있는 기억은 관리 콘솔에서 되돌리면 되므로 이 절차가 필요 없다.

**일부러 지운 기억이 되살아나지 않게 한다.** 되살리기 전에 삭제한 id 목록과 대조해야 하며 목록이 없으면 이 절차를 쓰지 않는다. 아래 스크립트는 대상 id가 하나라도 목록에 있으면 아무것도 쓰지 않고 멈춘다.

실행하기 전에 확인한다.

- 운영 DB의 마지막 마이그레이션이 백업의 `.counts.json`에 있는 `schemaMigrationsMax`와 같아야 한다. 다르면 표의 열이 맞지 않아 넣을 수 없다.
- 운영 DB에는 표 소유자나 `BYPASSRLS` 계정으로 접속한다.
- 기억이 속한 API 키가 운영 DB에 있어야 한다. 키를 지웠으면 외래 키 오류로 멈춘다.

순서는 다음과 같다.

1. 지우기 직전의 백업을 `--keep`으로 복구한다. 보고의 `target.database`가 복구본 이름이다.
   ```bash
   node scripts/ops/restore-verify.mjs --dump <저장 위치>/memento-<시각>.dump --keep
   ```
2. 아래 스크립트를 파일로 저장하고 맨 위 네 값을 채워 실행한다. `IDS`에는 따옴표로 감싼 id 목록이나 복구본에서 실행할 질의(예: `IDS="SELECT id FROM agent_memory.fragments WHERE topic = '<주제>'"`)를 넣는다. 운영 DB의 접속 대상은 `PGHOST` 등 PG 환경 변수로 준다.

```bash
SCRATCH_DB=<복구본 이름>
IDS="'<id1>','<id2>'"
ERASED_IDS=<삭제 목록 파일>
ALLOW_EMPTY_ERASED_IDS=no   # 삭제한 id 가 정말 하나도 없을 때만 yes

set -euo pipefail
scratch() { PGHOST=localhost PGPORT=35433 PGUSER=memento PGPASSWORD=memento_test psql -X -v ON_ERROR_STOP=1 -d "$SCRATCH_DB" "$@"; }
prod()    { psql -X -v ON_ERROR_STOP=1 "$@"; }   # 운영 접속은 PG 환경변수 또는 서비스 파일로 지정한다

umask 077
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# 삭제 목록 대조. 목록을 읽을 수 없거나 비어 있거나 대조 도구가 실패하면 모두 중단한다.
[ -f "$ERASED_IDS" ] && [ -r "$ERASED_IDS" ] || { echo "삭제 목록 파일이 없거나 읽을 수 없다: $ERASED_IDS" >&2; exit 1; }
tr -d '\r' < "$ERASED_IDS" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//; /^$/d' > "$WORK/erased.txt"
if [ ! -s "$WORK/erased.txt" ] && [ "$ALLOW_EMPTY_ERASED_IDS" != "yes" ]; then
  echo "삭제 목록이 비어 있어 중단한다 (삭제한 id 가 없다면 ALLOW_EMPTY_ERASED_IDS=yes)" >&2
  exit 1
fi
scratch -At -c "SELECT id FROM agent_memory.fragments WHERE id IN ($IDS)" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' > "$WORK/ids.txt"
[ -s "$WORK/ids.txt" ] || { echo "복구본에 대상 id 가 없어 중단한다" >&2; exit 1; }
status=0
grep -Fx -f "$WORK/erased.txt" "$WORK/ids.txt" >&2 || status=$?
case "$status" in
  0) echo "삭제 목록에 있는 id 가 대상에 들어 있어 중단한다" >&2; exit 1 ;;
  1) ;;
  *) echo "삭제 목록 대조에 실패해 중단한다 (grep 종료 코드 $status)" >&2; exit 1 ;;
esac

scratch -c "COPY (SELECT * FROM agent_memory.fragments WHERE id IN ($IDS)) TO STDOUT WITH (FORMAT csv)" > "$WORK/fragments.csv"
scratch -c "COPY (SELECT * FROM agent_memory.fragment_links WHERE from_id IN ($IDS) OR to_id IN ($IDS)) TO STDOUT WITH (FORMAT csv)" > "$WORK/links.csv"
scratch -c "COPY (SELECT * FROM agent_memory.fragment_versions WHERE fragment_id IN ($IDS)) TO STDOUT WITH (FORMAT csv)" > "$WORK/versions.csv"
scratch -c "COPY (SELECT * FROM agent_memory.fragment_claims WHERE fragment_id IN ($IDS)) TO STDOUT WITH (FORMAT csv)" > "$WORK/claims.csv"
scratch -c "COPY (SELECT * FROM agent_memory.fragment_evidence WHERE fragment_id IN ($IDS)) TO STDOUT WITH (FORMAT csv)" > "$WORK/evidence.csv"

prod <<SQL
BEGIN;
CREATE TEMP TABLE stage_fragments (LIKE agent_memory.fragments);
CREATE TEMP TABLE stage_links     (LIKE agent_memory.fragment_links);
CREATE TEMP TABLE stage_versions  (LIKE agent_memory.fragment_versions);
CREATE TEMP TABLE stage_claims    (LIKE agent_memory.fragment_claims);
CREATE TEMP TABLE stage_evidence  (LIKE agent_memory.fragment_evidence);
\copy stage_fragments FROM '$WORK/fragments.csv' WITH (FORMAT csv)
\copy stage_links     FROM '$WORK/links.csv' WITH (FORMAT csv)
\copy stage_versions  FROM '$WORK/versions.csv' WITH (FORMAT csv)
\copy stage_claims    FROM '$WORK/claims.csv' WITH (FORMAT csv)
\copy stage_evidence  FROM '$WORK/evidence.csv' WITH (FORMAT csv)

CREATE TEMP TABLE restored_ids AS
  SELECT s.id FROM stage_fragments s
   WHERE NOT EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = s.id);

INSERT INTO agent_memory.fragments SELECT * FROM stage_fragments ON CONFLICT DO NOTHING;

SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS link_cols
  FROM information_schema.columns
 WHERE table_schema = 'agent_memory' AND table_name = 'fragment_links' AND column_name <> 'id' \gset
SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS version_cols
  FROM information_schema.columns
 WHERE table_schema = 'agent_memory' AND table_name = 'fragment_versions' AND column_name <> 'id' \gset
SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS claim_cols
  FROM information_schema.columns
 WHERE table_schema = 'agent_memory' AND table_name = 'fragment_claims' AND column_name <> 'id' \gset

INSERT INTO agent_memory.fragment_links (:link_cols)
SELECT :link_cols FROM stage_links s
 WHERE EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = s.from_id)
   AND EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = s.to_id)
ON CONFLICT DO NOTHING;

INSERT INTO agent_memory.fragment_versions (:version_cols)
SELECT :version_cols FROM stage_versions s
 WHERE s.fragment_id IN (SELECT id FROM restored_ids)
   AND EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = s.fragment_id);

INSERT INTO agent_memory.fragment_claims (:claim_cols)
SELECT :claim_cols FROM stage_claims s
 WHERE s.fragment_id IN (SELECT id FROM restored_ids)
   AND EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = s.fragment_id);

INSERT INTO agent_memory.fragment_evidence
SELECT * FROM stage_evidence s
 WHERE s.fragment_id IN (SELECT id FROM restored_ids)
   AND EXISTS (SELECT 1 FROM agent_memory.fragments f WHERE f.id = s.fragment_id)
   AND EXISTS (SELECT 1 FROM agent_memory.case_events e WHERE e.event_id = s.event_id)
ON CONFLICT DO NOTHING;

UPDATE agent_memory.fragments f
   SET linked_to = COALESCE((
         SELECT array_agg(DISTINCT n.other)
           FROM (SELECT to_id AS other FROM agent_memory.fragment_links WHERE from_id = f.id
                 UNION ALL
                 SELECT from_id        FROM agent_memory.fragment_links WHERE to_id = f.id) n
       ), '{}')
 WHERE f.id IN (SELECT id FROM stage_fragments)
    OR f.id IN (SELECT from_id FROM stage_links UNION SELECT to_id FROM stage_links);
COMMIT;
SQL
```

3. 각 `INSERT 0 N`이 기대한 건수인지 본다. `superseded_by` 외래 키 오류로 멈추면 참조하는 기억의 id를 `IDS`에 더해 다시 실행한다. 같은 id가 이미 있으면 건드리지 않으므로 여러 번 실행해도 된다.
4. 복구본을 지운다.

   ```bash
   PGHOST=localhost PGPORT=35433 PGUSER=memento PGPASSWORD=memento_test psql -X -d postgres -c "DROP DATABASE \"$SCRATCH_DB\""
   ```

삭제 목록이 없거나 비어 있을 때, 복구본에 대상이 없을 때도 운영 DB에 쓰지 않고 멈춘다. 임시로 뽑은 기억 원문은 스크립트가 끝날 때 지워진다.

기억을 지울 때 함께 지워진 자료는 다음과 같이 돌아온다.

| 표 | 되살리는 방법 |
|-|-|
| `fragment_links` | 스크립트가 넣는다. 양쪽 기억이 모두 운영 DB에 있는 링크만 넣는다 |
| `fragment_versions` | 스크립트가 넣는다 |
| `fragment_claims` | 스크립트가 넣는다. 다시 만들려면 `scripts/backfill-claims.js`를 쓴다([유지보수](maintenance.md)) |
| `fragment_evidence` | 스크립트가 넣는다. 이어진 사건 기록이 운영 DB에 있는 행만 넣는다 |
| `fragment_synthetic_query` | 서버가 주기적으로 다시 만든다. LLM과 임베딩 비용이 든다 |
| `fragment_segment` | `node scripts/backfill-fragment-segments.js --apply`로 다시 만든다. 임베딩 비용이 든다 |
| `fragment_lineage`, `tool_feedback_fragments`, `fragment_use_events`, `lesson_outcomes` | 넣지 않는다. 어느 기억에서 나뉘었는지와 사용 기록이라 검색에는 필요하지 않다 |

되살린 기억은 바로 검색된다. Redis를 쓰면 키워드 색인에는 서버를 다시 시작할 때 최근 5,000건까지 들어간다.
