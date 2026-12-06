# Quota & Checkpoint Guard

**Quota & Checkpoint Guard** is a zero-dependency Claude Code plugin that continuously tracks your exact usage quota (`5-hour` and `7-day` windows) and context window consumption, warns you before hard cutoffs or auto-compaction, and captures deterministic code snapshots so you can resume from the **exact file, line, column, byte offset, and character** where you stopped.

---

## Key Features

- **Real-Time Quota & Context Telemetry (`statusLine` Bridge):** Reads official `rate_limits` and `context_window` payloads directly from Claude Code without extra API calls or HTTP `429` polling issues.
- **Burn-Rate Forecasting:** Estimates remaining turns before hitting your checkpoint threshold and displays live countdown timers until quota reset.
- **Deterministic Code Anchoring (`PostToolUse` & `PreCompact`):** Records full `git diff` patches, untracked file lists, `SHA-256` file hashes, and exact cursor coordinates (`file`, `line`, `col`, `byte_offset`, and trailing literal context) after every edit.
- **Progressive Safety Guardrails:**
  - **75% (Warning):** Advises smaller atomic steps.
  - **90% Quota / 85% Context (Checkpoint):** Instructs Claude to immediately write `.claude/quota-guard/HANDOFF.md`.
  - **96% Quota (Hard Guard):** Blocks further code edits outside `.claude/quota-guard/` via `PreToolUse` so the final 4% is preserved to save your handoff state safely.
- **Integrity-Verified Resume (`/quota-checkpoint-guard:resume`):** Verifies `SHA-256` checksums on `SessionStart` to detect external edits before resuming from the exact stopping character.

---

## Installation

### Option 1: Install Directly from GitHub Marketplace

Inside Claude Code, run:

```bash
/plugin marketplace add Samuklvm/quota-checkpoint-guard
/plugin install quota-checkpoint-guard@samuklvm-marketplace
