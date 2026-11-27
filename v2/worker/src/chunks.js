// Chunk validation and Vectorize-metadata building (API.md Chunk type).
export const MAX_CHUNK_TEXT = 1800;
export const MAX_BATCH = 50;
const MAX_METADATA_BYTES = 9500; // Vectorize allows 10 KiB per vector; keep headroom.

const SOURCE_RE = /^[A-Za-z0-9_-]{1,32}$/;
export const isValidSource = (s) => typeof s === "string" && SOURCE_RE.test(s);

const enc = new TextEncoder();
export const byteLen = (s) => enc.encode(s).length;

/** Leading decimal section id of a breadcrumb, e.g. "4.2.1.2 The Scout Is Tested" -> "4.2.1.2". */
export function sectionNumber(section) {
  const m = /^\s*(\d{1,3}(?:\.\d{1,3}){1,6})(?=[\s.:)\-–—]|$)/.exec(String(section ?? ""));
  return m ? m[1] : null;
}

export function buildMetadata(chunk) {
  const md = {
    source: chunk.source,
    docTitle: chunk.docTitle,
    section: chunk.section,
    url: chunk.url,
    text: chunk.text,
    contentHash: chunk.contentHash,
    fetchedAt: chunk.fetchedAt,
  };
  const sn = sectionNumber(chunk.section);
  if (sn) md.secnum = sn; // requires `create-metadata-index --property-name=secnum --type=string`
  return md;
}

/** Returns an error string or null. Never echoes chunk text into the error. */
export function validateChunk(c, expectedSource) {
  if (!c || typeof c !== "object") return "not an object";
  for (const k of ["id", "source", "docTitle", "section", "url", "text", "contentHash", "fetchedAt"]) {
    if (typeof c[k] !== "string" || c[k].length === 0) return `missing or empty string field "${k}"`;
  }
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(c.id)) return "id must be 8-64 chars of [A-Za-z0-9_-]";
  if (!isValidSource(c.source)) return "bad source";
  if (expectedSource && c.source !== expectedSource) return "chunk.source differs from body.source";
  if (c.text.length > MAX_CHUNK_TEXT) return `text longer than ${MAX_CHUNK_TEXT} chars`;
  if (!/^[0-9a-fA-F]{16,128}$/.test(c.contentHash)) return "contentHash must be hex";
  if (!/^https?:\/\//i.test(c.url)) return "url must be http(s)";
  if (Number.isNaN(Date.parse(c.fetchedAt))) return "fetchedAt is not an ISO date";
  if (byteLen(JSON.stringify(buildMetadata(c))) > MAX_METADATA_BYTES) return "chunk metadata exceeds the 10 KiB Vectorize limit";
  return null;
}

/** Validate an /admin/ingest body. Returns {error} or {value}. */
export function validateIngestBody(b) {
  if (!b || typeof b !== "object") return { error: "body must be a JSON object" };
  if (!isValidSource(b.source)) return { error: "source must match [A-Za-z0-9_-]{1,32}" };
  if (!Array.isArray(b.chunks)) return { error: "chunks must be an array" };
  if (b.chunks.length > MAX_BATCH) return { error: `at most ${MAX_BATCH} chunks per request (got ${b.chunks.length}); send smaller batches` };
  if (typeof b.runId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(b.runId)) return { error: "runId (uuid) is required" };
  if (b.final !== undefined && typeof b.final !== "boolean") return { error: "final must be boolean" };
  const seen = new Set();
  const chunks = [];
  for (let i = 0; i < b.chunks.length; i++) {
    const err = validateChunk(b.chunks[i], b.source);
    if (err) return { error: `chunks[${i}]: ${err}` };
    if (seen.has(b.chunks[i].id)) continue; // duplicate within batch: keep first
    seen.add(b.chunks[i].id);
    chunks.push(b.chunks[i]);
  }
  return { value: { source: b.source, runId: b.runId, final: b.final === true, chunks } };
}
