export const JOURNAL_DATABASE_VERSION = 6;

const V1_AUTHOR_EDIT = "storyos.command.apply-author-edit.request.v1";
const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
export const positiveU64 = (value: unknown): value is string => typeof value === "string" && U64.test(value)
  && BigInt(value) > 0n && BigInt(value) <= 18446744073709551615n;

/** Tells if `group` has the v1 request of before ADR 0107: the v1 form with a positive writer generation. */
export function hasVersion5Request(group: { command_schema?: unknown; frozen_request_body?: unknown }): boolean {
  const request = group.frozen_request_body as { command_schema?: unknown; writer_generation?: unknown } | undefined;
  return group.command_schema === V1_AUTHOR_EDIT && request?.command_schema === V1_AUTHOR_EDIT
    && positiveU64(request.writer_generation);
}
