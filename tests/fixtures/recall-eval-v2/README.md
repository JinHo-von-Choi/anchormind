# recall-eval-v2

Questions with known answers for `scripts/measure/recall-metrics.mjs`. The script runs them against your own data and prints how high the answers rank. For the commands, see the [testing guide](../../../docs/testing.md) (Korean).

## Keep real queries out of the repository

Put your files in `private/`. Git ignores `private/*.jsonl`, and the script reads both this directory and `private/`. Only `example.jsonl` belongs next to this README. Files must not contain personal data, secrets, or the text of stored fragments: write ids and queries only.

## Files

There is one JSONL file per kind of query. A missing file counts as zero queries. Blank lines and lines starting with `//` are ignored.

| File | Queries |
|-|-|
| `human_ko.jsonl` | Korean queries written by a person. Aim for 150 or more |
| `identifier.jsonl` | Exact names, settings, and ids |
| `temporal_holdout.jsonl` | Queries whose answers were created after `referenceDate` |
| `paraphrase_blind.jsonl` | Paraphrases written without reading the source text |
| `hard_negative.jsonl` | Queries with similar but wrong fragments listed in `distractors` |
| `synthetic.jsonl` | Queries written by a model. Reported separately and left out of the overall figures |
| `example.jsonl` | Format example. Its fragment ids exist in no database, and it is read only with `--examples` |

## Line format

```json
{"id": "hk-001", "subset": "human_ko", "domain": "ops", "query": "...", "tags": ["particle"],
 "relevant": [{"id": "frag-...", "grade": 3}], "distractors": ["frag-..."]}
```

| Field | Rule |
|-|-|
| `id` | Required. Unique across all files, including `private/`. Characters `A-Za-z0-9._-` |
| `subset` | Required. The file name without `.jsonl` |
| `query` | Required. Up to 500 characters. No duplicates within a workspace |
| `relevant` | Answers: a fragment `id` and a `grade` (1 related, 2 useful, 3 direct answer). A line without answers counts as unlabeled and is not measured |
| `distractors` | Fragment ids that must not rank above the answer. Cannot also be in `relevant` |
| `keywords` | Up to 20 strings sent as the recall `keywords`. Without it, the script takes keywords from the query (`--query-keywords`) |
| `tags` | Any of `spacing`, `particle`, `en_identifier`, `mixed_ko_en`. Figures are also reported per tag |
| `domain` | Required for `human_ko`: `research`, `coding`, `ops`, or `schedule` |
| `workspace` | Searches only this workspace. Without it, all workspaces are searched with master access |
| `referenceDate` | Required for `temporal_holdout` and not allowed elsewhere. `YYYY-MM-DD`, UTC. Answers must be created after the end of that day |
| `author` | Free text |
| `example` | `true` on every line of `example.jsonl`. Not allowed in other files |

Unknown fields are rejected. A `human_ko` query must contain Hangul.

| Tag | Use it when |
|-|-|
| `spacing` | The word spacing differs from the usual form |
| `particle` | The particles or endings differ |
| `en_identifier` | The query contains an English identifier. Needs a Latin letter |
| `mixed_ko_en` | Korean and English are mixed. Needs Hangul and a Latin letter |

## Adding queries

The person who writes the queries should not have seen the stored fragments. Otherwise the queries repeat the stored wording and search looks better than it is.

1. Write the queries in your own words and add them to `private/human_ko.jsonl` without `relevant`. Cover all four domains, and vary the spacing, particles, and English identifiers.
2. Find the answers afterwards, and never with the system under test. Labels found with memento recall favor what it already returns. Browse a database listing ordered by topic or time, or use plain SQL pattern matching. Add several answers if there are several, and put confusing fragments in `distractors`.
3. Run the measurement on a disposable restore of your data. `coverage.human_ko` shows how many queries are labeled. Answers missing from that database are listed in `labels.stale_fragments` and left out.
4. Check the format of every file.

```bash
node --test tests/unit/recall-eval-set.test.js
```
