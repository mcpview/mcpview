/**
 * Codes of the log lines written on the tool error path.
 *
 * Each line is one JSON object with a `code` from this list, so a log pipeline
 * can match it without parsing prose. The fields per code:
 *
 * - `TOOL_CALL_DEFECT`: `tool`, `requestId` (JSON-RPC id of the `tools/call`,
 *   when known), `thrown` (text of the thrown value). The reply is JSON-RPC
 *   -32603 `Internal error`; the text is in this line only.
 * - `TOOL_ERROR_HANDLING_FAILED`: `tool`, `requestId`, `thrown`. A framework
 *   bug while handling a failed call; the reply is a defect.
 * - `TOOL_ERROR_RESULT`: `tool`, `errorCode`. A tool error result was sent.
 * - `TOOL_ERROR_NONCONFORMING`: `tool`, then `fault` and `field` for a
 *   `ToolErrorContractError`, or `thrown`. A thrown `ToolError` whose fields no
 *   longer normalize; the reply is a defect.
 * - `TOOL_ERROR_MAPPED_TEXT`: `tool`. `toolErrorMapper` returned a string.
 * - `TOOL_ERROR_MAPPER_THREW`: `tool`, `thrown`. The original error then
 *   counts as a defect.
 * - `TOOL_ERROR_MAPPER_PAYLOAD_INVALID`: `tool`, then `fault` and `field` when
 *   known. The mapper result could not be rebuilt; the call is a defect.
 * - `UNDECLARED_TOOL_ERROR_CODE`: `tool`, `errorCode`. Once per tool and code.
 * - `OUTPUT_SCHEMA_REJECTS_TOOL_ERROR`: `tool`. Once per tool name, at
 *   registration.
 * - `OUTPUT_SCHEMA_NOT_CHECKED`: `tool`. The `outputSchema` did not compile
 *   under the draft it names, so it was not checked. Once per tool name.
 *
 * @module lib/server/tool-error-log-codes
 */

/** One code of {@linkcode TOOL_ERROR_LOG_CODES}. */
export type ToolErrorLogCode =
  | "TOOL_CALL_DEFECT"
  | "TOOL_ERROR_HANDLING_FAILED"
  | "TOOL_ERROR_RESULT"
  | "TOOL_ERROR_NONCONFORMING"
  | "TOOL_ERROR_MAPPED_TEXT"
  | "TOOL_ERROR_MAPPER_THREW"
  | "TOOL_ERROR_MAPPER_PAYLOAD_INVALID"
  | "UNDECLARED_TOOL_ERROR_CODE"
  | "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR"
  | "OUTPUT_SCHEMA_NOT_CHECKED";

/** Log codes of the tool error path. Each value equals its key. */
export const TOOL_ERROR_LOG_CODES: Readonly<
  { readonly [Code in ToolErrorLogCode]: Code }
> = Object.freeze({
  TOOL_CALL_DEFECT: "TOOL_CALL_DEFECT",
  TOOL_ERROR_HANDLING_FAILED: "TOOL_ERROR_HANDLING_FAILED",
  TOOL_ERROR_RESULT: "TOOL_ERROR_RESULT",
  TOOL_ERROR_NONCONFORMING: "TOOL_ERROR_NONCONFORMING",
  TOOL_ERROR_MAPPED_TEXT: "TOOL_ERROR_MAPPED_TEXT",
  TOOL_ERROR_MAPPER_THREW: "TOOL_ERROR_MAPPER_THREW",
  TOOL_ERROR_MAPPER_PAYLOAD_INVALID: "TOOL_ERROR_MAPPER_PAYLOAD_INVALID",
  UNDECLARED_TOOL_ERROR_CODE: "UNDECLARED_TOOL_ERROR_CODE",
  OUTPUT_SCHEMA_REJECTS_TOOL_ERROR: "OUTPUT_SCHEMA_REJECTS_TOOL_ERROR",
  OUTPUT_SCHEMA_NOT_CHECKED: "OUTPUT_SCHEMA_NOT_CHECKED",
});
