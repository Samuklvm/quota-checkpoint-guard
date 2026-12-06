---
name: checkpoint
description: Save all current progress, technical decisions, and the exact code stopping position (file, line, column, and exact trailing characters) into .claude/quota-guard/HANDOFF.md before hitting usage or context limits.
---

Execute this checkpoint protocol immediately:

1. Check if `.claude/quota-guard/quota-guard.config.json` exists in the active workspace to read custom thresholds.
2. **If workspace files are accessible (Claude Cowork / Claude Code):**
   - Inspect the active file being edited and determine the exact line number, column number, and trailing characters where work stopped.
   - Write or overwrite `.claude/quota-guard/HANDOFF.md` with:
     - **Session Telemetry:** Timestamp, estimated/reported quota used and remaining, and context pressure.
     - **Completed Work:** Concise checklist of implemented and verified changes.
     - **Exact Stopping Point:** Relative file path, exact line and column numbers, and a literal 5-line code snippet marking `<<STOPPED_HERE>>` at the exact stopping character (never modify the source file itself with markers).
     - **Next Atomic Step:** The exact next characters/lines to write upon resuming, followed by the build or test command to run next.
   - Also write `.claude/quota-guard/snapshot.json` storing `captured_at`, `active_file`, `line`, `col`, `exact_tail`, and `next_atomic_step`.
3. **If running in Claude Chat (no local files):**
   - Print a structured `### QUOTA-GUARD CHECKPOINT` block with the exact stopping file, line, column, `<<STOPPED_HERE>>` snippet, and next atomic step so the user can paste it into a new chat.
4. Confirm concisely to the user the exact file, line, and column saved.