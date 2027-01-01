# Versioning policy for the API and export format

[한국어](api-versioning.md)

These rules say what keeps working in your clients and exported files when you upgrade the server.

| Item | Version | Rule |
|-|-|-|
| MCP protocol | Date of the specification (such as `2025-11-25`) | Support is dropped only for versions the MCP specification has retired |
| Tool schemas | Major version of the server | Within a major version, things are only added |
| Admin REST API | Major version of the server | Incompatible changes are announced 6 months ahead |
| Database schema | Migration number | The new structure is added first, and the old one is removed in a later release |
| Export files | Format version (integer) | The current version and the one before it can be read |

## MCP protocol

The supported versions and how the server picks one are in the [API reference](api-reference.en.md#protocol-versions). New versions can be added at any time. A version is removed only after the MCP specification marks it as retired.

## Tool schemas

| May change within a major version | Changes only in the next major version |
|-|-|
| Adding optional arguments | Adding required arguments |
| Adding response fields | Removing or renaming arguments and response fields, or changing what they mean |
| New tools, descriptions | Removing or renaming tools |

Write programs that read responses so that they ignore fields they do not know.

## Admin REST API

Fields and optional parameters can be added without notice. A change that breaks existing calls, such as removing a response field or adding a required parameter, follows these steps.

1. The change is announced, and the old behavior stays for at least 6 months.
2. During that time, affected responses carry a `Deprecation` header and a `Sunset` header with the date the behavior ends.
3. The old behavior is removed in the first major version after that period.

This does not cover columns that are missing because the caller chose an older export format.

How to use lists, error formats, and resumable imports is in the [API reference](api-reference.en.md#admin-api).

## Database schema

Changes are made in two stages so that you can upgrade several servers one at a time.

| Stage | What it does | Condition |
|-|-|-|
| Expand | Adds nullable columns, new tables, new indexes, and `NOT VALID` constraints | A server of the previous version must keep working |
| Contract | Removes columns and tables and tightens constraints | Only when every server includes the expand stage, and in a different release from it |

For how to write migration files, see [Migration conventions](migration-conventions.md) (Korean). For building an index on a large table, see [Online migration](operations/online-migration.md) (Korean).

## Export file format

### Format versions

| Version | Structure | Read | Write |
|-|-|-|-|
| 2 | Header line, fragment lines, link lines, history lines (optional), end line | Yes | Default |
| 1 | Fragment lines only. 17 columns | Until 2027-10-03 at least | On request |

When a new version comes out, the version two steps back may no longer be readable. Before that happens, the date in the table above is changed to announce it. When you import a version 1 file, `format` in the response has `deprecated: true` and `accepted_until`.

A file of an unreadable version is rejected without storing anything. The admin API returns 400 `unsupported_format_version` and the CLI exits with code 1. Within the same version, unknown fields are ignored.

### Choosing a version

For an export, the version is decided in this order.

1. `format_version` of the admin API or `--format-version` of the CLI
2. `version` in the `Accept` header (such as `application/x-ndjson; version=1`)
3. The current version

For an unsupported version, the admin API returns 406 and the list of supported versions, and the CLI exits with code 1.

An export in version 1 leaves out links, history, and the columns added in version 2, such as `workspace`, `key_id`, and `context_summary`. Use version 2 for backups.

### Lines in version 2

Each line is one JSON object, and `record` is its kind. A line without `record` is read as a version 1 fragment.

| record | Content |
|-|-|
| `header` | `format` (`memento-fragments`), `version`, `schema_migration` (number of the last migration), `exported_at`, `scope` (conditions of the export), `includes` (kinds of lines in the file) |
| `fragment` | One fragment. The columns are below |
| `link` | `from_id`, `to_id`, `relation_type`, `created_at`, `weight`, `confidence`, `decay_rate`, `quarantine_state`. Only links whose fragments were both exported |
| `version` | Earlier content of a fragment: `fragment_id`, `content`, `topic`, `keywords`, `type`, `importance`, `amended_at`, `amended_by`, `agent_id`, `workspace`, `resolution_status`, `outcome`, `phase`. Only on request |
| `end` | `counts`: number of lines per kind. The import compares it with what it read to find cut files |

Closed fragments are included only when you export with `status` set to `closed` or `all`.

### How each column is imported

There are two ways to import. A normal import cleans up the text by the same rules as a new store. A restore is for recovering a backup and stores the saved values as they are. A restore works only with version 2 files. Turn it on with `restore=trusted` in the admin API or `--restore` in the CLI.

| Column | Normal import | Restore |
|-|-|-|
| `id`, `topic`, `type`, `source`, `agent_id`, `case_id`, `goal`, `outcome`, `phase`, `resolution_status`, `assertion_status`, `context_summary`, `session_id`, `workspace`, `idempotency_key`, `affect`, `linked_to` | Value in the file | Value in the file |
| `keywords` | Changed to lower case | Changed to lower case |
| `created_at`, `valid_from`, `valid_to`, `mention_time`, `event_time`, `event_time_end`, `event_time_precision` | Value in the file | Value in the file |
| `content` | Sensitive values are masked and long text is cut. Text that is too short is rejected | Only sensitive values are masked |
| `importance` | Up to the limit for the type | Value in the file |
| `ttl_tier` | `warm` | Value in the file |
| `workspace_source` | `explicit` with a `workspace`, otherwise `unscoped` | Value in the file |
| `quality_verified`, `quality_rationale` | Cleared | Value in the file |
| `is_anchor` | Value in the file for the admin API and a CLI run on the server | Value in the file |
| `origin`, `trust_tier` | `origin` from the file, tier up to 2. Without the columns, `import` and 2 | Same |
| `review_state`, `review_reason` | A fragment that was waiting for review waits for review again | Same |
| `key_id` | Not used. Stored under the key you choose for the import | Same |
| `content_hash`, `estimated_tokens`, `validation_warnings` | Recalculated | Same |
| `access_count`, `accessed_at`, `verified_at`, `utility_score` | Start over | Same |
| `observed_client` | Not used. Stored as the client that ran the import | Same |

- If `created_at`, `valid_from`, `valid_to`, or `mention_time` is later than tomorrow or cannot be read, it is not used. `created_at` then becomes the time of the import.
- Search vectors (`embedding`) are not in the file; the importing server builds them again. Internal server state such as access activity and index marks is not in the file either.
- A restore trims spaces at the start and end of the text. If `MEMENTO_WRITE_GATE` is off, sensitive values are not masked either.
- After a restore, the audit log has whether it finished, stopped, or failed, with the results up to that point.

### Duplicates and conflicts

| Situation | Result |
|-|-|
| The same text already exists | `duplicates` |
| The same id exists with another text | Rejected as `id_conflict`. `--idempotent` in the CLI counts the same id under the same key as `duplicates` |
| Another fragment uses the same `idempotency_key` | Rejected as `idempotency_conflict` |
| The fragments of a link are not both in the same import | The link is rejected |
| Not a single line can be recognized | Everything is rejected. The admin API returns 400 `no_valid_records` and the CLI exits with code 1 |

Link and history lines must come after the fragment lines.

### Backup and recovery

When you restore into an empty database, the links and the columns marked "Value in the file" above are the same as in the original. A normal import keeps only the fragments that follow the storing rules the same, and counts the others as `transformed` or `rejected`. So use a restore to recover a backup.
