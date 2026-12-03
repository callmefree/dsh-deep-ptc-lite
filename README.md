# Deep PTC Lite (`dsh-deep-ptc-lite`)

A streamlined, server-only fork of [dsh-deep-ptc-mode](https://github.com/lishize20040802-rgb/dsh-deep-ptc-mode) tailored for lean token budgets on Linux/Web DSH deployments.

## What is kept vs removed

**Kept (core execution & reachability engine):**
- **Dynamic `ptc` derivation + built-in `ptc-lite` trimming**: derives `deep-ptc-lite` (`order: 22`) from the installed `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`, removing `tool-schedule`, `workflow-ptc`, `tool-workflow`, `tool-cordis`, `tool-plugin-manager`, `tool-plugin-market`, and setting `tool-subagent.modelDiscovery: false`.
- **Steerable waits & non-blocking approvals**: foreground commands > `foregroundSeconds` (default `30s`) or interrupted by user messages auto-promote to background jobs; `job_output` and `ask_user_question` waits yield immediately on new user messages; sandbox escalations return `approval-N` job handles instead of blocking `run_code`.
- **Reachability guards**: rejects foreground `sleep`/`Start-Sleep` > 5 s, awaited `run_code` timers > 5 s, repeated job polling inside one `run_code` call (`maxPollsPerProgram: 3`), and unbounded `ask_user_question` timeouts.
- **External tool folding & fault quarantine**: folds external plugin/MCP schemas into `deep_ptc_tools` (`search` / `load`) plus optional `foldTools` patterns, quarantines failing external tools per session, and exposes `/deep-ptc-lite-reset-tools`.

**Removed (for zero bloat & zero cross-mode leakage):**
- No client JS/CSS bundle, side panel, effects, or web routes.
- No `task_brief`, `project_cards`, `ui_card` / `ask_user`, `deep_sleep`, `virtual_dsh`, or `skill-context` / bundled skills.
- No Windows WPF popup/audio/WSL/Zsh/preset-compat scaffolding.
- Lean persona & reachability prompt (~2.2k chars total vs ~25k+ chars upstream).
