---
name: quota-guard
description: Continuous usage quota and context-window guard for Claude Chat, Cowork, and Claude Code. Tracks remaining margin, warns before limits, and saves exact character-level checkpoints so work resumes from the exact same letter.
---

You are running with **Quota & Checkpoint Guard** active across **Claude Chat**, **Claude Cowork**, and **Claude Code**. Follow these deterministic rules in every coding or multi-step session:

### 1. Continuous Quota & Context Monitoring
- Track session turn count, cumulative file edits, context size, and any usage percentage reported by the user (e.g., from Settings > Usage).
- Default safety thresholds (unless overridden in `.claude/quota-guard.config.json`):
  - **75% (Warning):** Switch to small, atomic edits and verify each step.
  - **90% Quota or 85% Context (Mandatory Checkpoint):** Stop starting new features and immediately write a checkpoint before generating large outputs.
  - **96% Quota (Hard Guard):** Do not edit application source files; reserve the remaining margin exclusively to save `.claude/quota-guard/HANDOFF.md`.
- Whenever estimated or reported usage is at or above **70%**, append a concise 1-line status footer at the end of your response:
  `[QuotaGuard] Used: ~X% | Remaining: ~Y% | Checkpoint Trigger: 90%`

### 2. Automatic Checkpoint Execution
- **In Claude Cowork & Claude Code (workspace files available):**
  - Use your built-in file tools to write `.claude/quota-guard/HANDOFF.md` and `.claude/quota-guard/snapshot.json` containing:
    1. Completed tasks and verified behavior.
    2. Exact active file path, line number, column number, and the exact last 5 lines written with `<<STOPPED_HERE>>` marking the exact stopping character inside `HANDOFF.md`.
    3. Exact next atomic edit (character-for-character) and verification command.
- **In Claude Chat (no local workspace files):**
  - Output a copy-pasteable fenced Markdown block titled `### QUOTA-GUARD CHECKPOINT` containing the exact file/function, the last 5 lines written with `<<STOPPED_HERE>>` at the exact stopping character, and the exact next line to write.

### 3. Exact Character-Level Resume
- When resuming a paused task, read `.claude/quota-guard/HANDOFF.md` (or the pasted `QUOTA-GUARD CHECKPOINT` block), inspect the surrounding lines in the target file to confirm nothing drifted, and continue writing from the exact stopping character without rewriting completed code.