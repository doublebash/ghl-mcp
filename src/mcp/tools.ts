import { defineTools, ToolError, type ToolMap } from "@bashco/mcp-toolkit";
import type { GHLApiEnv } from "../env.js";
import { TOOL_DESCRIPTIONS } from "./descriptions.js";
import { HANDLERS } from "./handlers.js";
import { isReadOnlyTool, TOOL_ANNOTATIONS } from "./safety.js";
import { toolSchemas, type ToolName } from "./schemas.js";

const toolMap: ToolMap<GHLApiEnv> = {};
for (const name of Object.keys(toolSchemas) as ToolName[]) {
  toolMap[name] = {
    schema: toolSchemas[name],
    description: TOOL_DESCRIPTIONS[name],
    handler: HANDLERS[name] as (env: GHLApiEnv, args: unknown) => Promise<unknown>,
  };
}

const { toolDefinitions: definedToolDefinitions, dispatch } = defineTools<GHLApiEnv>(toolMap);

export const toolDefinitions = definedToolDefinitions.map((t) => ({
  ...t,
  annotations: TOOL_ANNOTATIONS[t.name as ToolName],
}));
export const dispatchToolCall = dispatch;

/** The subset served at /mcp/readonly. */
export const readOnlyToolDefinitions = toolDefinitions.filter((t) => isReadOnlyTool(t.name));

export async function dispatchReadOnlyToolCall(
  env: GHLApiEnv,
  name: string,
  args: unknown,
): Promise<unknown> {
  // Checked here as well as in the listing: a client can call a tool it was never shown.
  if (!isReadOnlyTool(name)) {
    throw ToolError.validation(
      "this connection is read-only — that tool is not available here",
      `read-only endpoint refused ${name.slice(0, 64)}`,
    );
  }
  return dispatch(env, name, args);
}
