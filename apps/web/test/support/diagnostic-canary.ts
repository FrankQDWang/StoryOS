import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/** One JSON line that the Diagnostic Projection formatter writes (ADR 0047). */
interface DiagnosticLine {
  readonly level: string;
  readonly target: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly span?: Readonly<Record<string, unknown>>;
  readonly spans?: readonly Readonly<Record<string, unknown>>[];
}

/** Returns a unique value that no StoryOS source contains. */
export function canary(label: string): string {
  return `storyos-canary-${label}-${randomUUID()}`;
}

/** Returns the test database URL with a canary application name, so that the URL is a canary. */
export function canaryDatabaseUrl(applicationName: string): string {
  const databaseUrl = process.env.STORYOS_TEST_DATABASE_URL;
  assert.ok(databaseUrl, "run through scripts/verify-project-scope.sh");
  const separator = databaseUrl.includes("?") ? "&" : "?";
  return `${databaseUrl}${separator}application_name=${applicationName}`;
}

// Check parent spans too. A nested event can repeat the fields of its whole call path.
const allowedFields = new Set([
  "message", "time.busy", "time.idle", "channel", "reason", "sql_state", "operation", "attempt", "elapsed_us",
]);
const allowedSpan = new Set([
  "name", "method", "route", "status", "lookup", "correlation_id", "project_id", "command_id", "command_kind",
  "author_command_admission_id", "run_id", "export_id", "fence_token", "attempt", "outcome", "elapsed_us",
  "model_attempt_id", "request_kind", "adapter", "observation", "usage", "input_tokens", "output_tokens", "sql_state",
]);

/** Parses the JSON lines of the canary cases and checks their field lists. */
export function diagnosticLines(stderr: string): DiagnosticLine[] {
  return stderr.split("\n").filter((line) => line.length > 0).map((line) => {
    const parsed: unknown = JSON.parse(line);
    assert.ok(parsed !== null && typeof parsed === "object", line);
    const record = parsed as DiagnosticLine;
    assert.deepEqual(Object.keys(record).filter((key) =>
      !["timestamp", "level", "fields", "target", "span", "spans"].includes(key)), []);
    const warning = record.level === "WARN" && ["Worker attempt failed", "Run Lease renewal failed",
      "Model Stream Event append deferred", "Model Stream Event append failed"].includes(String(record.fields.message));
    assert.deepEqual(Object.keys(record.fields).filter((key) => !allowedFields.has(key)
      && !(warning && (key === "run_id" || key === "model_attempt_id"))), []);
    for (const span of [record.span, ...record.spans ?? []]) {
      if (span) assert.deepEqual(Object.keys(span).filter((key) => !allowedSpan.has(key)), []);
    }
    return record;
  });
}

/** Requires that stderr contains no canary value. */
export function assertNoCanary(stderr: string, canaries: readonly string[]): void {
  assert.doesNotMatch(stderr, /sha256:|[0-9a-f]{64}/i);
  for (const value of canaries) {
    assert.equal(stderr.includes(value), false, `stderr contains the canary ${value}`);
  }
}

/** Returns the close events of the spans with this name. */
export function closedSpans(lines: readonly DiagnosticLine[], name: string): DiagnosticLine[] {
  return lines.filter((line) => line.fields.message === "close" && line.span?.name === name);
}
