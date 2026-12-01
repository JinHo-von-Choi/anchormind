import { ensureDatabaseUrl } from "./_database-url.js";

export const usage = [
  "Usage: memento-mcp backfill",
  "",
  "Backfill missing embedding vectors for existing fragments.",
  "",
  "Options:",
  "  (none — uses POSTGRES_* / EMBEDDING_* env vars)",
  "",
  "Examples:",
  "  memento-mcp backfill",
].join("\n");

export default async function backfill(_args) {
  ensureDatabaseUrl();
  await import("../../scripts/backfill-embeddings.js");
}
