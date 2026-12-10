// The Google Antigravity surface: the Antigravity CLI (`agy`), the Antigravity app and the
// Antigravity IDE. They are one agent runtime, and all three read the user's customizations from
// one directory, `~/.gemini/config`.
//
// Two writes, and the KEY is in no command:
//
//  * `~/.gemini/config/mcp_config.json` — `mcpServers.telem`: the hosted Telem MCP, the key as a
//    literal header, 0600. mcp-json.ts has the rules, with two differences. The url is under
//    `serverUrl`, the key Antigravity's own `agy mcp add` writes (Antigravity reads `url` too, and
//    an entry that has only `url` keeps it). And a new entry marks telem_search and telem_fetch
//    `eager`: Antigravity loads an MCP tool on demand by default, so the model must find the tool
//    and then call it through the built-in `call_mcp_tool`; an eager tool is in the model's tool
//    list from the start, as on every other host. The lineage hook handles both.
//  * `~/.gemini/config/plugins/telem/` — an Antigravity plugin. Antigravity finds a plugin there
//    with no registration, and it is on by default. It holds `plugin.json` (the manifest),
//    `hooks.json` at the plugin root (one PreToolUse group that runs the lineage hook with
//    `--harness antigravity`), and the hook scripts (`hooks/`) and the Telem skill
//    (`skills/telem/`) copied from the Claude Code plugin this package ships. Antigravity runs a
//    plugin's hook with the plugin folder as the working directory, so the command is relative.
//
// The server is not in the plugin's own mcp_config.json: a plugin cannot hold the key (a plugin
// server takes its secrets from `variables` the user types into a dialog), and Antigravity would
// name the server `telem_telem`.
// Never `~/.gemini/config/config.json`: it is Antigravity's own state (it records the plugins the
// user turned off), and a plugin needs no entry there to load.

import { join } from "node:path"

import { isObj, parseJsonObject, type Json } from "./mcp-json.ts"

/** The plugin's directory name: Antigravity's install identifier for it. */
export const ANTIGRAVITY_PLUGIN_DIRNAME = "telem"
/**
 * Antigravity matches this regex against the tool name. An eager Telem tool is
 * `mcp_<server>_telem_search`; a tool loaded on demand runs through the built-in `call_mcp_tool`,
 * which every MCP server's tools share, so the hook itself looks at the tool that call names and
 * answers nothing for any other.
 */
export const ANTIGRAVITY_HOOK_MATCHER = "call_mcp_tool|mcp_.*telem_(search|fetch)"
/** Relative to the plugin folder, which is the hook's working directory. */
export const ANTIGRAVITY_HOOK_COMMAND = "node ./hooks/lineage.mjs --harness antigravity"
/** Seconds Antigravity waits for the hook. It only reads files. */
const ANTIGRAVITY_HOOK_TIMEOUT = 30
/** hooks.json groups its events under a name of the author's choice. */
const ANTIGRAVITY_HOOK_NAME = "telem-lineage"

/** How Antigravity's `mcpServers.telem` differs from Cursor's and Devin's (mcp-json.ts). */
export const ANTIGRAVITY_MCP_ENTRY = {
  urlKey: "serverUrl",
  entryExtra: { tools: { telem_search: { eager: true }, telem_fetch: { eager: true } } },
} as const

/** `~/.gemini/config`: the one customization directory of the CLI, the app and the IDE. */
export function antigravityConfigDir(home: string): string {
  return join(home, ".gemini", "config")
}
export function antigravityMcpPath(configDir: string): string {
  return join(configDir, "mcp_config.json")
}
/** `~/.gemini/config/plugins/telem`: the hook scripts live in its `hooks/`. */
export function antigravityPluginDir(configDir: string): string {
  return join(configDir, "plugins", ANTIGRAVITY_PLUGIN_DIRNAME)
}
export function antigravityManifestPath(pluginDir: string): string {
  return join(pluginDir, "plugin.json")
}
/** At the plugin ROOT: Antigravity does not read `hooks/hooks.json` from a native plugin. */
export function antigravityHooksPath(pluginDir: string): string {
  return join(pluginDir, "hooks.json")
}
export function antigravitySkillPath(pluginDir: string): string {
  return join(pluginDir, "skills", "telem", "SKILL.md")
}

/**
 * The plugin's manifest. The version is the Claude Code plugin's, whose hook scripts and skill
 * the plugin carries. Null when that manifest is missing or has no version. Antigravity drops a
 * top-level key it does not know, so only its own keys are written.
 */
export function antigravityPluginManifest(claudeManifest: string | null): string | null {
  const manifest = parseJsonObject(claudeManifest)
  if (!isObj(manifest) || typeof manifest.version !== "string" || !manifest.version) return null
  const out: Json = {
    name: ANTIGRAVITY_PLUGIN_DIRNAME,
    displayName: "Telem",
    description:
      "Telem web search and page fetch for Google Antigravity. Each search and page read is recorded with the conversation and turn it belongs to.",
    version: manifest.version,
    author: { name: "Telem", url: "https://telem.ai" },
    homepage: "https://telem.ai",
  }
  return `${JSON.stringify(out, null, 2)}\n`
}

/** The plugin's hooks.json: one PreToolUse group that runs the lineage hook. */
export function antigravityHooksJson(): string {
  const handler = { type: "command", command: ANTIGRAVITY_HOOK_COMMAND, timeout: ANTIGRAVITY_HOOK_TIMEOUT }
  const file = { [ANTIGRAVITY_HOOK_NAME]: { PreToolUse: [{ matcher: ANTIGRAVITY_HOOK_MATCHER, hooks: [handler] }] } }
  return `${JSON.stringify(file, null, 2)}\n`
}

export type AntigravityHooksEdit =
  | { status: "unchanged" }
  | { status: "write"; contents: string; created: boolean; changes: string[]; addedHook: boolean }

/** The plugin's hooks.json is ours whole (the plugin folder is), so it is written as it must be. */
export function planAntigravityHooks(source: string | null): AntigravityHooksEdit {
  const contents = antigravityHooksJson()
  if (source === contents) return { status: "unchanged" }
  const created = source === null
  return {
    status: "write",
    contents,
    created,
    changes: [created ? "add the telem PreToolUse hook" : "update the telem PreToolUse hook"],
    addedHook: created,
  }
}

/** How to take the plugin out again. */
export function antigravityHooksUndoLine(edit: { created: boolean }, path: string, pluginDir: string): string {
  return edit.created ? `rm -r ${pluginDir}` : `in ${path}: undo the edits listed above`
}
