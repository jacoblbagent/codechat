/**
 * Everything tool-related for the chat's agent mode, in one folder:
 *
 * - defs.ts  — the OpenAI-style function schemas the model sees
 * - run.ts   — runAgentTool, the executor (never throws)
 * - host.ts  — createAgentTools, binding the host to the workspace
 * - types.ts — shared interfaces
 */

export type { Workspace, AgentToolResult, AgentHost, ToolkitDeps, AgentTools } from './types'
export { AGENT_TOOL_DEFS } from './defs'
export { runAgentTool } from './run'
export { createAgentTools } from './host'
