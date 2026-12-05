# Deep PTC Lite (`dsh-deep-ptc-lite`)

A streamlined, server-only fork of [dsh-deep-ptc-mode](https://github.com/lishize20040802-rgb/dsh-deep-ptc-mode) tailored for lean token budgets on Linux/Web DSH deployments.

> **Credits & Upstream Attribution**
>
> Special thanks to [@lishize20040802-rgb](https://github.com/lishize20040802-rgb) for creating the original **[dsh-deep-ptc-mode](https://github.com/lishize20040802-rgb/dsh-deep-ptc-mode)** plugin!
> `dsh-deep-ptc-lite` is derived directly from `dsh-deep-ptc-mode` (its dynamic `ptc` derivation, steerable wait wrappers, non-blocking approval jobs, reachability guards, and `deep_ptc_tools` folding/quarantine engine) and preserves the original upstream MIT [LICENSE](./LICENSE) (`Copyright (c) 2026 lishize20040802-rgb`).

## What is kept vs removed

**Kept (core execution & reachability engine):**
- **Dynamic `ptc` derivation + built-in `ptc-lite` trimming**: derives `deep-ptc-lite` (`order: 22`) from the installed `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`, removing `tool-schedule`, `workflow-ptc`, `tool-workflow`, `tool-cordis`, `tool-plugin-manager`, `tool-plugin-market`, and setting `tool-subagent.modelDiscovery: false`.
- **Steerable waits & non-blocking approvals**: foreground commands > `foregroundSeconds` (default `30s`) or interrupted by user messages auto-promote to background jobs; `job_output` and `ask_user_question` waits yield immediately on new user messages; sandbox escalations return `approval-N` job handles instead of blocking `run_code`.
- **Reachability guards**: rejects foreground `sleep`/`Start-Sleep` > 5 s, awaited `run_code` timers > 5 s, repeated job polling inside one `run_code` call (`maxPollsPerProgram: 3`), and unbounded `ask_user_question` timeouts.
- **On-demand tool folding & fault quarantine**: folds external plugin/MCP schemas and low-frequency built-in tools into `deep_ptc_tools` (`search` / `load`), quarantines failing external tools per session, and exposes `/deep-ptc-lite-reset-tools`.

**Removed (for zero bloat & zero cross-mode leakage):**
- No client JS/CSS bundle, side panel, effects, or web routes.
- No `task_brief`, `project_cards`, `ui_card` / `ask_user`, `deep_sleep`, `virtual_dsh`, or `skill-context` / bundled skills.
- No Windows WPF popup/audio/WSL/Zsh/preset-compat scaffolding.
- Lean persona & reachability prompt (~2.8k chars total vs ~25k+ chars upstream).

## Default Tool Folding (`DEFAULT_FOLD_TOOLS`)

To minimize initial `tools:sdk` prompt overhead without removing capabilities, `deep-ptc-lite` folds **12 low-frequency official built-in tools** (alongside external/MCP tools) into `deep_ptc_tools` by default (`DEFAULT_FOLD_TOOLS` in `lib/model.mjs`):

- **Long-horizon goals & deliverables**: `create_goal`, `get_goal`, `update_goal`, `present`
- **MCP resources**: `list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`
- **Web**: `web_search`, `web_fetch`
- **Office documents**: `office_convert`, `office_recalculate`, `office_render` (activate the `office` skill, then load them on demand)

**Kept resident in `tools:sdk` (plus direct `run_code`):**
- Core high-frequency tools: `run_code`, `deep_ptc_tools`, `bash`, `read`, `edit`, `write`, `glob`, `grep`, `ask_user_question`, `skill` (as well as `read_image` and `wait_agent`).
- Delegation: `subagent`, `subagent_fork`, `list_agents`, `send_message` — declared complete in the same `tools:sdk` group as `wait_agent` (`interrupt_agent` appears there too when `tool-subagent-control.interrupt` is enabled; the official `ptc` preset sets it to `false`).
- Background jobs: `job_list`, `job_output`, `job_kill`.
- Planning: `todo_write`.

**2026-12-04 revision:** delegation, background jobs and `todo_write` moved back to resident (they were folded on 2026-12-03 and cost a `search`+`load` round trip on every use), and `office_*` took their place in the folded set (zero calls across 321 sessions). Folding is never removal: every folded tool stays discoverable and loadable.

Folded built-in tools retain their official (non-external) status: they remain protected against fault quarantine, preserve all reachability/blocking guards, and can be discovered and expanded per session at any time via `deep_ptc_tools({ action: 'search', ... })` and `deep_ptc_tools({ action: 'load', names: [...] })`.

## Customizing `foldTools`

`foldTools` is configured on `deep-ptc-lite-settings` (`lib/index.mjs`) and accepts exact tool names or trailing-wildcard prefix patterns (e.g. `"web_*"`, `"mcp__*"`):

```yaml
# Example: in cordis.patch.yml under deep-ptc-lite-settings config
foldTools: [] # Override with an empty array to keep all official tools expanded
```

- **Default**: `[...DEFAULT_FOLD_TOOLS]` (the 12 built-in tools listed above).
- **Restore all official tools**: set `foldTools: []` explicitly.
- **Custom list / prefixes**: pass an explicit array of tool names or `prefix*` patterns; `run_code` and `deep_ptc_tools` are always kept resident even if listed.
- **Disable SDK compaction altogether**: set `compactToolCatalog: false` (or `toolCompatibility: false`).

## Measured Size Reduction

Verified in an isolated DSH instance (`@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + `dsh-deep-ptc-lite`, with `deep-ptc-lite` preset mounted and `agentPresets.compositionInventory()` reporting `broken: null`):

| Metric | Before (`v1-stable`) | After (`DEFAULT_FOLD_TOOLS`) | Delta |
| --- | ---: | ---: | ---: |
| Resident tools in `tools:sdk` | 24 | 11 | -13 |
| `tools:sdk` section chars | 24,298 | 12,882 | -11,416 (-47.0%) |
| Total assembled prompt chars | 32,235 | 20,810 | -11,425 (-35.4%) |

*(Note: measured on 2026-12-03 with the then-default 17 folded tools; the isolated test instance had no search credentials or external MCP server configured, so 13 of the 17 `DEFAULT_FOLD_TOOLS` were mounted, and live setups with `web_search` and `*_mcp_resource*` active save additional schema characters. The 2026-12-04 default restores 8 of those mounted tools to resident — that instance would now show 19 resident tools — so treat the table as the ceiling of the saving, not the current figure. Not re-measured in an isolated instance.)*

## Development & Tests

```bash
npm test
```
