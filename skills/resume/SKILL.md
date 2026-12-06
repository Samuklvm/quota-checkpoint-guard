---
name: resume
description: Resume work from the exact saved character position by validating .claude/quota-guard/HANDOFF.md and snapshot.json before making any edits.
---

Execute this deterministic resume protocol before editing any code:

1. **If workspace files are accessible (Claude Cowork / Claude Code):**
   - Read `.claude/quota-guard/HANDOFF.md` and `.claude/quota-guard/snapshot.json`.
   - Read 20 lines surrounding the saved `line` number in `active_file` to verify the exact `exact_tail` characters match what is on disk.
   - If the file was modified externally since the checkpoint, show the differences and ask the user before overwriting.
2. **If running in Claude Chat:**
   - Locate the `QUOTA-GUARD CHECKPOINT` block in the conversation history and verify the exact `<<STOPPED_HERE>>` anchor.
3. State in 4 lines or fewer: the target file, the exact stopping line/column, and the immediate next edit, then continue coding directly from that exact character.