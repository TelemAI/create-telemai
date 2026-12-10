# @telemai/create

The guided Telem installer. One command detects which agent hosts you have,
verifies your API key, writes the unified `.telem` config every Telem surface
reads, and installs Telem into each host you pick.

```bash
npm create @telemai
```

**Node 20 or newer, and node — not bun.** `npm create @telemai` resolves to this
package (npm's rule: `npm init @usr` → `npm exec @usr/create`), and the published
bundle carries a `#!/usr/bin/env node` shebang. The prompt library this uses is
broken under Bun ([oven-sh/bun#4835](https://github.com/oven-sh/bun/issues/4835):
arrow keys stop working in a select that follows a text prompt and the terminal is
left unresponsive), so `bun x @telemai/create` is not supported even though
OpenCode itself is a Bun binary.

## What it does

1. **Detects** which of `opencode`, `claude`, `codex`, `pi`, `openclaw`, `hermes`, and the
   Python toolchain (`python3`/`pip`/`uv`, `telem-mcp`) are on your PATH.
2. **Picks the tools.** With exactly one agent host on this machine, it uses that one
   and says so (add others with `--client`). `--client` names them at a terminal too.
   Otherwise it asks which tools to install into, grouped. Every tool in the catalog is
   listed, always: the ones this machine has are pre-checked and sorted first, and
   the rest keep their place with a dimmed `(not detected on this machine)`. Space
   toggles one, the group header toggles a group, and deselecting everything is a
   valid answer (you get your key and `~/.telem/telem.json` and nothing else).
3. **Takes your API key**, masked, and verifies it with one authenticated Search
   request, carrying a body the router rejects before any provider runs, so
   verification spends no search budget. It is sent to
   `POST {baseUrl}/v1/search`. Auth is resolved ahead of body validation, so
   `422`/`400`/`2xx` mean the key is good and `401`/`403` mean it is bad —
   anything else, a 404 included, is reported as `unexpected` rather than as a
   verdict on the key. Two answers keep the key and say what needs fixing instead:
   `402` (the account can't pay: out of credits, a spend limit, a suspended
   subscription) and `403` on a key already saved (the account or the key is refused).
   The router's own reason is shown as it is; no decision reads it. (`/v1/me/*` is **not** used —
   those routes are OIDC/human-session only and reject every real `tlm_` key.)
   A key already on disk is checked and used with no question; to use another,
   run with `--login`. When there is no usable key (none saved, the saved key gets a
   `401`, or `--login`), it first asks how you want to add one: **Paste an existing
   key** (the default) or **Create a new key in the Telem console**. Create opens
   `https://app.telem.ai` in your browser (`open` on macOS, `xdg-open` on Linux,
   `rundll32` on Windows; the URL is printed too, so a browser that does not open
   stops nothing) and then asks you to paste the new key. A new key starts with no
   searches, sessions or monitors of its own. Both ways, an empty paste skips the key.
   A run from flags (`--yes`, CI, `--json`, or no terminal) asks nothing and opens
   nothing. The deployment unreachable? That is a branch, not a dead end.
4. **Writes Telem's recommended search defaults** with no questions: auto-routing on
   (`autoRouting: "accuracy"`) unless `~/.telem/telem.json` already says otherwise.
   Everything else stays at Telem's defaults. `--auto-routing`, `--project` and the
   files below are there for anyone who wants to tune.
5. **Installs each surface** (see the table below).
6. **Summarizes** what was written, what ran, and how to undo every file it
   touched, then closes with the numbered **Next steps** (which apps to restart)
   and a verdict that reads what actually happened: done, partly done (something
   still needs you), or failed — and the exit code goes with it.

### Where things are written

| File | What | Mode |
|---|---|---|
| `~/.telem/credentials.json` | `{"apiKey", "baseUrl"}` — the ONE credential home — plus `"mcpUrl"` only for a private MCP endpoint (`--mcp-url`); a hosted install never has it | `0600`, in a `0700` directory |
| `~/.telem/telem.json` | your Telem options, read by every surface | `0644` |
| `<project>/.telem/telem.json` | the same, shared with the repo (offered only inside a project) | `0644` |
| `~/.config/opencode/opencode.json(c)` | `@telemai/opencode-plugin` added to the `plugin` array | unchanged |
| `~/.codex/config.toml` | `[mcp_servers.telem]` pointing at the hosted MCP, with your key in its `http_headers` Authorization line; `model_reasoning_summary = "detailed"` so Codex emits the summaries the hook captures; a `[hooks.state."…"]` entry pre-trusting the plugin's hook; plus `web_search` only if you consent | `0600` when it carries the key, otherwise unchanged |
| `~/.claude/settings.json` | `pluginConfigs["telem@telem"].options.TELEM_API_KEY` — the key the Claude Code plugin's inline MCP server reads; `"mcp__plugin_telem_telem__telem_search"` and `"mcp__plugin_telem_telem__telem_fetch"` in `permissions.allow`, so Claude Code runs Telem search and page reads without asking (only these two read-only tools; none is added for a tool your own `permissions.deny` or `permissions.ask` rule covers, because your rule wins); plus `"WebSearch"` and `"WebFetch"` in `permissions.deny` only if you consent (this switches Claude Code's default web search and fetch to Telem) | `0600` |
| `~/.telem/plugins/claude-plugin-telem/` | the Claude Code plugin (its manifests, hooks and skill), copied unchanged. Claude Code runs the plugin from this folder, so it does not depend on the npx cache. A re-run writes the files over the old ones and never deletes the folder; the hook keeps its state there (`window.json`, `config-notice.json`). To remove it: `claude plugin uninstall telem@telem`, then `claude plugin marketplace remove telem`, then `rm -r ~/.telem/plugins/claude-plugin-telem` | `0644` |
| `~/.config/muse/settings.json` (or `$XDG_CONFIG_HOME/muse/`) | `mcpServers.telem` pointing at the hosted MCP (a `mcp_servers` block is renamed to `mcpServers`, as Muse does), with your key in its `Authorization` header, a `User-Agent: telem-muse` header (the hosted server refuses requests without one, and Muse sends none; a value you set yourself is kept), and `"mode": "optional"`; a `hooks.PreToolUse` entry that runs the telem hook (a handler you added beside it stays); plus `tools.web_search.mode = "off"` only if you consent | `0600` when it carries the key |
| `~/.config/muse/telem/`, `~/.config/muse/skills/telem/` | the telem Muse hook (and the two Codex hook modules it uses), and the telem skill | `0644` |
| `~/.copilot/mcp-config.json` (or `$COPILOT_HOME/`) | `mcpServers.telem` over `http` to the hosted MCP, with your key in its `Authorization` header. It is the literal key: Copilot's agent in VS Code does not read a variable from VS Code's own config | `0600` when it carries the key |
| `~/.copilot/settings.json` (or `$COPILOT_HOME/`) | `extraKnownMarketplaces.telem` (a directory source) and `enabledPlugins["telem@telem"] = true`, the two keys Copilot's own `/plugin install` writes | unchanged |
| `~/.copilot/hooks/telem.json` (or `$COPILOT_HOME/`) | the same two hooks as a user hook file, for VS Code's **Local** agent (the Chat view's "Local" session target), which does not load Copilot plugins | `0644` |
| `~/.telem/plugins/copilot-plugin-telem/` | the Claude Code plugin's hooks and skill, with a Copilot `plugin.json` (no inline server) and `hooks.json` (the lineage hook with `--harness vscode`, and a hook that records each prompt as the turn) | `0644` |
| `~/.cursor/mcp.json` | `mcpServers.telem` pointing at the hosted MCP (`url` and `headers`), with your key in its `Authorization` header | `0600` when it carries the key |
| `~/.cursor/hooks.json` | two handlers of the telem lineage hook: `preToolUse` (`--harness cursor`) and `afterAgentThought` (`--harness cursor --thought`, which records the model's thinking for the next Telem call). Handlers you added stay | `0644` |
| `~/.telem/plugins/cursor-telem/`, `~/.cursor/skills/telem/` | the lineage hook (from the Claude Code plugin) with the two modules it imports, and the telem skill. The hook keeps the current turn's thoughts in `cursor-thoughts.json` there (`0600`) until a Telem call takes them | `0644` |
| `~/.config/devin/mcp_config.json` (`%APPDATA%\devin\` on Windows) | `mcpServers.telem` pointing at the hosted MCP (`url` and `headers`), with your key in its `Authorization` header | `0600` when it carries the key |
| `~/.config/devin/config.json` (`%APPDATA%\devin\` on Windows) | a `hooks.PreToolUse` group that runs the telem lineage hook with `--harness devin` (a handler you added beside it stays) | `0644` |
| `~/.telem/plugins/devin-telem/`, `~/.config/devin/skills/telem/` | the lineage hook with the two modules it imports, and the telem skill | `0644` |
| `~/.gemini/config/mcp_config.json` | `mcpServers.telem` pointing at the hosted MCP (`serverUrl`, the key Antigravity's own `agy mcp add` writes, and `headers`), with your key in its `Authorization` header. A new entry also marks `telem_search` and `telem_fetch` as `eager` under `tools`, so the two tools are in the model's tool list from the start | `0600` when it carries the key |
| `~/.gemini/config/plugins/telem/` | an Antigravity plugin: `plugin.json`, a `hooks.json` with one `PreToolUse` group that runs the telem lineage hook with `--harness antigravity`, the lineage hook with the two modules it imports (`hooks/`), and the telem skill (`skills/telem/`). Antigravity's own `config.json` is never written | `0644` |
| `~/.grok/config.toml` (or `$GROK_HOME/config.toml`) | `[mcp_servers.telem]` pointing at the hosted MCP, with your key in its `headers` Authorization line; plus `disable_web_search = true` and a `[permission]` allow rule for the two Telem tools, each only if you consent | `0600` when it carries the key |
| `~/.grok/hooks/telem.json`, `~/.grok/telem/`, `~/.grok/skills/telem/` | the Grok Build PreToolUse hook (its own file), the hook script with the two modules it imports, and the telem skill | `0644` |

**The API key never appears on a command line and is never printed.** The
installer refuses to run a command, print an instruction, or emit a summary
containing it.

It is written to at most **nine** files, all `0600` — which of them a given run
touches depends on the surfaces you install:

- `~/.telem/credentials.json` — always: the credential home every surface falls
  back to;
- `~/.codex/config.toml` — *only* if you install Codex, as the `Authorization:
  Bearer …` header of `[mcp_servers.telem]`. The hosted Telem MCP is a remote
  server that authenticates each request, so it has no credentials.json to read;
  the key has to travel in the table. Re-runs reconcile that header with your
  current key, so rotating the key (or adding one after a keyless install) fixes
  Codex on the next run.
- `~/.grok/config.toml` — *only* if you install Grok Build: the same header, in
  `[mcp_servers.telem]`'s `headers`, for the same reason.
- `~/.claude/settings.json` — *only* if you install the Claude Code plugin, as
  `pluginConfigs["telem@telem"].options.TELEM_API_KEY`. The plugin declares a
  required `userConfig.TELEM_API_KEY` that its inline `mcpServers.telem` reads;
  a non-interactive install cannot answer that prompt, so the installer stages the
  value there instead of putting it on a command line.
- `~/.config/muse/settings.json` — *only* if you install Muse CLI, as the
  `Authorization: Bearer …` header of `mcpServers.telem`, for the same reason as
  Codex. It is the literal key, never a `${VAR}` reference: Muse turns off every MCP
  server for the run, without an error, when a header names an unset variable.
- `~/.copilot/mcp-config.json` — *only* if you install VS Code (`--client vscode`): the same
  `Authorization: Bearer …` header of `mcpServers.telem`, for the same reason.
- `~/.cursor/mcp.json` — *only* if you install Cursor, and
  `~/.config/devin/mcp_config.json` — *only* if you install Devin Desktop: the same
  header, for the same reason.
- `~/.gemini/config/mcp_config.json` — *only* if you install Google Antigravity: the
  same header, for the same reason.

The note before the key question says how many of these files your run writes,
and the summary at the end names each one by its real path.

### Per-surface steps

| `--client` | What happens |
|---|---|
| `opencode` | adds `@telemai/opencode-plugin` to the `plugin` array of `opencode.json`/`opencode.jsonc` |
| `claude-code` | copies the telem plugin to `~/.telem/plugins/claude-plugin-telem/`, then `claude plugin marketplace add ~/.telem/plugins/claude-plugin-telem` + `claude plugin install telem@telem` (hosted MCP + lineage hooks; key staged into plugin config), and on a re-run `claude plugin update telem@telem`. Every run uses `marketplace add`, never `marketplace remove` or `plugin uninstall`, so a re-run also moves an older install off the npx cache folder and keeps your key. A `telem` marketplace you added from GitHub is left as it is; only `claude plugin update telem@telem` runs. Telem search and fetch go into `permissions.allow`, so they run without a prompt. `"WebSearch"` and `"WebFetch"` in `permissions.deny` only with your consent, which switches Claude Code's default web search and fetch to Telem. |
| `codex` | points `[mcp_servers.telem]` in `~/.codex/config.toml` at the hosted MCP (url + auth header), then `codex plugin marketplace add TelemAI/codex-plugin` + `codex plugin add telem@telem` for the reasoning hook and the telem skill. Codex skips an untrusted plugin hook *silently* and has no CLI to trust one, so the installer also pre-grants that hook's trust in `config.toml`. An existing stdio table is left exactly as it is — the local server it starts is deprecated, and nothing rewrites a table this installer did not write; an *older hand-written* reasoning hook under `~/.codex/hooks/` is replaced only with your consent (`--codex-migrate-hooks`) — without it the plugin is not installed, because both hooks would fire on every search — and if this run *cannot* install the plugin (no `codex` on PATH, no plugin source), the old hook is left exactly as it is and the surface is reported `manual` rather than installed. `web_search = "disabled"` only with your consent, which switches Codex's default web search and fetch to Telem. Needs no local `telem-mcp`. |
| `muse` | writes `mcpServers.telem` (the hosted MCP, `"mode": "optional"` so an unreachable server never aborts a Muse run) and a `hooks.PreToolUse` entry into `~/.config/muse/settings.json`, and copies the telem hook and skill beside it. Re-runs update the key and the routing header in place and replace the hook files; a custom `url` is left alone. `tools.web_search.mode = "off"` only with your consent (`--muse-disable-web-search`), which switches Muse's default web search and fetch to Telem. Needs no Muse command and no Python. |
| `grok` | points `[mcp_servers.telem]` in `~/.grok/config.toml` at the hosted MCP (url + auth header), writes the PreToolUse hook into its own `~/.grok/hooks/telem.json`, and copies the hook and the telem skill into `~/.grok/`. The hook sends lineage, the reasoning before each call, and your `.telem` options. Grok Build runs a user hook only in a folder you trust, and while one is installed it asks you to trust each new folder. `disable_web_search = true` only with your consent, which switches Grok's default web search and fetch to Telem (X search stays), and a `[permission]` allow rule for `telem_search` and `telem_fetch` only with your consent; a `[permission]` table you already have is never edited. Needs `node` for the hook. |
| `vscode` | for VS Code's agent through GitHub Copilot (the Copilot and Local session targets) and Copilot CLI. `copilot`, its name in 0.1.28, still works: writes `mcpServers.telem` (the hosted MCP over `http`, with your key) into `~/.copilot/mcp-config.json`, copies the telem plugin (the Claude Code plugin's lineage hook and skill, with Copilot's own `plugin.json` and `hooks.json`) to `~/.telem/plugins/copilot-plugin-telem/`, and registers it in `~/.copilot/settings.json`. The hook sends lineage on each Telem call; Copilot keeps its model's reasoning encrypted, so no reasoning is sent. Re-runs update the key in place and replace the plugin files; a custom `url` is left alone. Needs no Copilot command; needs `node` for the hook. |
| `cursor` | for Cursor's agent: writes `mcpServers.telem` (the hosted MCP, with your key) into `~/.cursor/mcp.json`, a `preToolUse` and an `afterAgentThought` handler into `~/.cursor/hooks.json`, and copies the lineage hook to `~/.telem/plugins/cursor-telem/` and the telem skill to `~/.cursor/skills/telem/`. Each Telem call carries lineage and the model's thinking since the turn began or since the previous Telem call. Not in `~/.claude/settings.json`, which Cursor also reads: Claude Code would run the hook too. Cursor's cloud agents ignore the hook's input change for hosted MCP tools, so their searches carry no lineage. Needs no Cursor command; needs `node` for the hook. |
| `devin` | for Devin Desktop (formerly Windsurf) and its Devin Local agent, and the Devin CLI (one agent harness): writes `mcpServers.telem` (the hosted MCP, with your key) into `~/.config/devin/mcp_config.json`, a `hooks.PreToolUse` group into `~/.config/devin/config.json`, and copies the lineage hook to `~/.telem/plugins/devin-telem/` and the telem skill to `~/.config/devin/skills/telem/`. Each Telem call carries lineage and the model's thinking since the turn began or since the previous Telem call, read from Devin's own session file (`~/.local/share/devin/cli/sessions.db`, read-only; needs Node 22.13 or newer, else the call carries lineage only). Devin runs hooks only in a workspace that is not in Restricted Mode. Needs no Devin command; needs `node` for the hook. |
| `antigravity` | for Google Antigravity: the Antigravity CLI (`agy`), the Antigravity app and the Antigravity IDE (one agent runtime, one config directory). Writes `mcpServers.telem` (the hosted MCP, with your key) into `~/.gemini/config/mcp_config.json`, and a plugin into `~/.gemini/config/plugins/telem/`: its manifest, a `PreToolUse` hook, the lineage hook and the telem skill. Antigravity loads the plugin with no other step. Each Telem call carries lineage and the model's thinking and visible text since the turn began or since the previous Telem call, read from Antigravity's own transcript of the conversation (read-only). The hook does not change who approves a Telem call: your Antigravity permission settings decide, and the first call asks unless a rule such as `mcp(telem/*)` allows it. A run with no terminal (`agy -p`) cannot ask, so it needs that rule. Re-runs update the key and the routing header in place and replace the plugin's files; a server you added with `agy mcp add telem …` at the hosted url gets the key and keeps its other settings. Needs no Antigravity command; needs `node` on the PATH Antigravity starts with, for the hook. |
| `pi` | `pi install npm:@telemai/pi-telem` |
| `openclaw` | `openclaw plugins install npm:@telemai/openclaw-plugin --force` (plus `--accept-capabilities` when that OpenClaw's `plugins install --help` lists it: 2026.10 refuses a non-interactive install without it, and older builds do not know the flag) + `openclaw config set tools.alsoAllow` (merged with whatever it already allows, because `config set` replaces the array). The wizard owns the version gate: openclaw below `2026.7.1` cannot load the plugin and is refused rather than "installed" into. It does **not** delegate to `telem-openclaw-setup` — that is a source-checkout dev tool (`npm ci` + `--link`), and the published tarball has no lockfile for `npm ci`. |
| `hermes` | `hermes plugins install TelemAI/hermes-plugin --yes-deps --enable`: Hermes clones the plugin and installs `telem-sdk` into its own managed environment. On a re-run, when `~/.hermes/plugins/telem` (or `$HERMES_HOME/plugins/telem`) already exists, only `hermes plugins enable telem`. The key comes from `~/.telem/credentials.json`, like every surface. |
| `claude-skill` | `telem-install-skill` |
| `mcp-json` | prints a ready-to-paste `mcpServers` snippet for the **hosted** server (`https://mcp.telem.ai/mcp`, or your `--mcp-url` + an `Authorization: Bearer` header). Nothing local is spawned, so it needs no Python; paste your own key from `~/.telem/credentials.json` — the installer never prints it |

The Claude Skill (`claude-skill`) runs a `telem-sdk` console script, so it needs
the Python SDK — and it is the only surface that does. If it is missing, the
installer offers to install it with the first package manager it finds, in this
order: `uv tool install`, `pip3 install`, `pip install`, `python3 -m pip install`.
If you decline — or if no Python package manager exists at all, in which case it
offers to install `uv` itself (user-level, no sudo, and only with `--install-uv`
non-interactively) and the skill finishes on a re-run — it prints the command as a
manual step. `codex`, `claude-code`, `muse`, `vscode`, `cursor`, `devin`, `antigravity` and `mcp-json` are **not** among them: all
eight talk to the hosted MCP over https, so a run without the skill never offers
the Python install.

### Options you can set yourself

`~/.telem/telem.json` supports ten keys. The installer asks about none of them: it
writes `autoRouting` (on) when the file has no value, and leaves the rest to you:

| Key | What it does | How to set it |
|---|---|---|
| `fields` | an explicit result-field list, instead of a `tier` | edit `~/.telem/telem.json` (or `TELEM_FIELDS`) |
| `providersExclude` | drop providers from the set that would otherwise run | edit `~/.telem/telem.json` (or `TELEM_PROVIDERS_EXCLUDE`) |
| `providerOverrides` | raw per-provider request parameters | edit `~/.telem/telem.json` |

The other three — `fetchProviders`, `fetchTier`, `fetchNoCache` — are fetch
options, not search ones: which providers read a page, the fetch tier, and skipping
the shared fetch cache. They are measurement and cost refinements rather than
first-run questions, and they take effect only on a surface that sends fetch
options.

The installer never removes a key it did not ask about, so anything you set by hand
survives every re-run.

### The deployment URL

The wizard does not ask. It uses `https://router.telem.ai`, or whatever
`~/.telem/credentials.json` already records. **Given a different Telem endpoint? Pass `--base-url`** —
it is both configured and verified against.

A private deployment usually has its own MCP endpoint too. **Pass `--mcp-url`** with
the full URL, path included — it is used as given, nothing is appended:

```sh
npx @telemai/create --base-url https://router.example.com --mcp-url https://mcp.example.com/mcp \
  --key-env TELEM_API_KEY --client codex --yes
```

Every surface that talks to the hosted MCP then points at it instead: Codex, Grok
Build, Muse, VS Code, Cursor, Devin, Antigravity, the `mcp-json` snippet, and the Claude Code
plugin (the installer's copy in `~/.telem/plugins/claude-plugin-telem` gets the url in
its `.claude-plugin/plugin.json`; the copy is otherwise unchanged). Both urls are saved
in `~/.telem/credentials.json` (`baseUrl`, and `mcpUrl` when it is not the hosted one),
so later runs — `--login` included — keep them without the flags; that holds on a
re-run that keeps your saved key, too (a `--base-url` your saved key was just refused
at is not saved). A server entry on the hosted endpoint, or on the one saved before, is
repointed and re-keyed. Once you name a deployment (`--mcp-url`, the hosted url
included, or a saved `mcpUrl`), an entry carrying the key saved in `credentials.json`
is also yours: it is repointed and re-keyed, which finds a tool a narrower run left on
the old endpoint. Without one, an entry on any other url is your own server — a proxy,
say — and is never written, whatever key it holds; a run that replaces your key names
each such entry still holding the old one. On a private install the run also names
entries on other urls.
The url is used verbatim, so one with spaces, quotes, `\`, `<>`, a control character,
`${` or a `user:pass@` part is refused, and plain `http://` to another machine is
warned about (for `--base-url` too: the key would cross the network in cleartext, and
an http→https redirect drops the Authorization header, so requests fail with 401). A
`--base-url` other than the hosted one, with no `--mcp-url`, warns as well when you
install an MCP tool: that tool would send your key to the hosted MCP server. A saved `mcpUrl` the installer cannot use stops the run, naming the
file; fix or remove it, or pass `--mcp-url`. `--mcp-url https://mcp.telem.ai/mcp` goes back to the hosted
endpoint and drops `mcpUrl` from the file. A Claude Code `telem` marketplace you added
from GitHub is not the installer's copy, so it keeps the hosted server (the run warns).

## Flags

The flags are the non-interactive API. On a non-TTY — a pipe, `CI=true`, or
`--yes` — the wizard **never prompts**; it takes everything from flags and exits
1 with the missing ones listed if it cannot.

```
--yes, -y                     never prompt: run from flags only (still needs
                              --client or --login), and consent to the Python SDK
                              install
--client <name>               surface to install; repeatable or comma-separated
--login                       use a new key even if one is saved: verify it, save
                              it, and give it to every tool this run sets up
--base-url <url>              Telem deployment to configure and verify against
--mcp-url <url>               Telem MCP endpoint every hosted tool points at, used
                              as given (e.g. https://mcp.example.com/mcp); for a
                              private deployment. Saved, so later runs keep it
--key-env <VAR>               read the API key from this env var instead of prompting
--auto-routing <mode>         let Telem choose the providers for each search:
                              accuracy | off. On (accuracy) by default; "off" turns
                              it off and is kept on later runs. accuracy is available
                              now; latency and search_cost routing are coming shortly
--project                     also write <cwd>/.telem/telem.json
--codex-disable-web-search    also switch Codex's default web search and fetch to
                              Telem (sets web_search = "disabled" in its config)
--claude-disable-web-search   also switch Claude Code's default web search and
                              fetch to Telem (adds "WebSearch" and "WebFetch" to
                              permissions.deny in its settings.json)
--no-codex-reasoning          skip the Codex telem plugin and model_reasoning_summary
--codex-migrate-hooks         replace an older hand-written Codex reasoning hook
                              with the telem Codex plugin
--install-uv                  consent to the whole Python bootstrap: install
                              telem-sdk with whatever package manager is found
                              and, if none is, install uv itself (user-level, no
                              sudo). Non-interactive consent — at a terminal the
                              wizard asks. --yes consents to the first half only
--write-unverified            write a key whose verification could not be completed
                              (unreachable, 429/5xx, unexpected status); never a 401/403
--json                        machine-readable summary on stdout; implies a
                              non-interactive run (flags only, never prompts)
--dry-run                     print the staged plan; write nothing
--help, -h / --version, -V
```

Exit codes: `0` done, `1` error, `130` cancelled. A surface that failed is an
exit 1 even when no command failed (an unparseable config, an openclaw below the
version floor); a surface that still needs your hands is an exit 0 whose closing
line says "partly set up" rather than claiming success.

With `--json`, stdout carries exactly one JSON document on **every** path. A run
that produced a plan emits the summary; a run that ended before it had one — bad
flags, a missing `--client`, an unparseable config, a rejected key, a cancel —
emits `{"version", "ok": false, "error": {"code", "message", "remedy"}}`. Branch on
`ok`, and match on `error.code` rather than on `message`.

```bash
# CI / scripted (--yes is what makes it flags-only; CI=true does the same)
npm create @telemai -- --yes --client opencode --client codex --key-env TELEM_API_KEY --json

# rotate a key and nothing else
npx @telemai/create --login --key-env TELEM_API_KEY

# see the plan without touching anything
# (--yes is what makes it flags-only; an interactive --dry-run still runs the live
#  key check, and any question it needs)
npx @telemai/create --yes --client opencode --key-env TELEM_API_KEY --dry-run
```

## Guarantees

- **A cancelled run writes nothing.** Every write is staged in memory and
  committed at the very end; Ctrl+C at the last question leaves the machine
  exactly as it was. `--dry-run` is the same plan without the commit.
- **Re-runs are idempotent.** Existing `telem.json`, `credentials.json`,
  `opencode.json`, and `config.toml` are read first and offered as defaults. Keys
  the installer does not manage are never touched, comments in JSONC survive, and
  a file it cannot parse **aborts with the path named** rather than being
  overwritten.
- **A failure names what it wrote.** The commit is one call at the end, but it is
  not atomic across files: if it dies part way, the epilogue lists the files that
  did land instead of claiming nothing was written.
- **Files are written create-with-mode then renamed.** `writeFileSync(…, {mode})`
  applies the mode only when it creates the file, and write-then-`chmod` leaves a
  window where a credential is world-readable; neither is used here.
- **Deprecated per-host config is reported, not migrated.** The old
  `~/.config/opencode/telem.json`, `~/.config/pi/telem.json`,
  `<project>/.opencode/telem.json` and `<project>/.pi/telem.json` files
  **outrank** the user-level `~/.telem/telem.json` the installer writes, so an
  answer one of them also sets would never take effect. The installer names the
  file and the keys it still decides. It does not move or delete them: they belong
  to the surface that shipped them.

## Alpha bootstrap (`install.sh`)

Alpha testers install through a one-liner that hands off to this wizard:

```
curl https://docs.telem.ai/install.sh | sh
    -> exec npm create @telemai
```

The script is deliberately dumb (the `rustup-init.sh` pattern): it checks node,
then `exec`s the wizard. It does no prompting of its own, writes no files, and
carries no credentials — the `@telemai` packages are public, so fetching them
needs no auth.

`docs-site/public/install.sh` (canonical) and `docs-site/public/alpha_install.sh`
(the alpha-era name, kept for links already in the wild) are hosted copies and must
stay byte-identical to the file here — edit this one, copy it over both.
`docs-site/its own suite fails the docs-site suite on any drift;
the copies did drift once, silently, before that test existed.

### Supported environments

`install.sh` is POSIX sh and must be **run by a POSIX shell**. Verified matrix:

| OS | Shell(s) | `sed` |
|---|---|---|
| macOS | `/bin/sh` (bash in POSIX mode), `dash`, `zsh` | BSD |
| Linux (Debian/Ubuntu/…) | `dash` (the distro `sh`), `bash` | GNU |
| Alpine / minimal CI images | busybox `ash` | busybox |
| Windows via **WSL**, **Git Bash**, or **MSYS2** | that environment's `sh` | GNU / busybox |

The three `sed` flavors differ in exactly the ways that bit us — none adds a
newline to a final line that lacks one, and all anchor `$` *after* a trailing
`\r` — so the script is written to be correct on all three.

**Native Windows `cmd.exe` and PowerShell are NOT supported.** They cannot execute
a POSIX shell script at all, so `install.sh` does not half-work there — it is not
theirs to run. A Windows alpha tester has two clean paths:

1. Run `install.sh` inside **WSL** or **Git Bash** (a real POSIX shell), **or**
2. Skip the bootstrap and run `npm create @telemai` directly — it is the same
   wizard, and with the packages public there is nothing to configure first.

### What the bootstrap absorbed

The wizard is the single installer; the behaviors below live here as tested
behavior rather than as shell:

- **Human error translation.** `src/errors.ts` (`translateInstallError`) and the
  POSIX twin `telem_translate_error` in `install.sh` turn misleading raw failures
  into actionable ones: an npm **E404** on a `@telemai` package is a name or
  version typo, or a `registry=` pointed at a mirror that does not proxy npmjs
  (it fires at every place a `@telemai` package is installed — the bootstrap's npm
  handoff and the wizard's per-surface installs); a
  pip/uv **"No matching distribution"** for `telem-sdk` is the Python 3.10 floor; and
  under **WSL**, an npm that resolves to a Windows install is a PATH-interop dead end.
- **Host version floor.** `src/detect.ts` (`versionAtLeast` + `MIN_OPENCLAW_VERSION`
  = `2026.7.1`) refuses to install into an openclaw too old to load the plugin. Only
  openclaw has a documented floor; the other hosts detect and proceed.
- **User-level PATH.** A just-installed node bin dir is prepended to the run's PATH
  in `install.sh`; a deferred user-level `uv` finishes its SDK surfaces on a re-run,
  which the summary states plainly. Rewriting your shell rc is **not** adopted —
  this installer's config lives in `~/.telem`, not in your shell startup files.

## Development

```bash
npm test          # node --test, no install needed (the bundle tests skip until built)
npm install       # only needed to build or typecheck
npm run build     # esbuild -> dist/index.js, one file, zero runtime deps
npm run smoke     # node dist/index.js --help
npm run typecheck # tsc --noEmit
```

The pure logic (flag parsing, the config edits, the interview, the plan) lives in
small modules with no IO; `run.ts` takes every capability it needs as a port, so
the whole flow is drivable from a test without a terminal, a network or a
filesystem. `src/ui.ts` is the only file that touches `@clack/prompts`, and it
imports it dynamically — a non-interactive run never loads it.

## License

Copyright (c) 2026 Telem AI. Licensed under the [Apache License, Version 2.0](LICENSE).
