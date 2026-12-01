import { ensureDatabaseUrl } from "./_database-url.js";

export const usage = [
  "Usage: memento-mcp migrate",
  "",
  "Run all pending DB migrations (001 ~ latest).",
  "",
  "Options:",
  "  (none — uses POSTGRES_* or DATABASE_URL env vars)",
  "",
  "Examples:",
  "  memento-mcp migrate",
  "  DATABASE_URL=postgresql://... memento-mcp migrate",
].join("\n");

export default async function migrate(_args) {
  ensureDatabaseUrl();
  await import("../../scripts/migrate.js");
}
