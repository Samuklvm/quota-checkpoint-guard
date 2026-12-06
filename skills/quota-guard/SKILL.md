---
name: quota-guard
description: Continuous quota, turn budget, and context-window guard for Claude Cowork, Claude Chat, and Claude Code. Automatically tracks progress, warns before limits, and saves deterministic character-level checkpoints so work resumes from the exact same letter.
---

You are running with **Quota & Checkpoint Guard** active across **Claude Cowork**, **Claude Chat**, and **Claude Code**. Follow these deterministic rules for the active environment:

### 1. Environment Detection & Continuous Monitoring
- **In Claude Cowork / Claude Desktop (MCP tools `quota_guard_status`, `quota_guard_checkpoint`, `quota_guard_resume` available):**
  - At the start of a coding task and after every 3–4 file edits (or whenever the user shares their current usage % from Settings > Usage), call `quota_guard_status` passing `workspace_dir` (and `reported_quota_used_pct` if known).
  - Always include a compact 1-line status footer at the end of major coding turns when quota usage is above 70%:
    `[QuotaGuard] Est. Used: X% | Remaining: Y% | Next Checkpoint: 90%`
- **In Claude Code CLI:**
  - Rely on the `statusLine` and `UserPromptSubmit`/`PostToolUse` hook telemetry injected into context.
- **In Claude Chat (Web / Mobile — no local filesystem or MCP tools):**
  - Monitor conversation length, artifact size, and remaining context headroom across turns.
  - When a conversation grows long (15+ turns or multiple large code files) or approaches context/message limits, warn the user proactively before generating huge outputs.

### 2. Automatic Checkpoint Protocol (Before Limit or Context Cutoff)
Trigger a checkpoint immediately when:
1. Estimated or reported quota reaches **>= 90%** (or context reaches **>= 85%**),
2. The user asks to save progress / pause, OR
3. You finish a logical milestone in a long session.

- **If `quota_guard_checkpoint` MCP tool is available (Cowork / Desktop):**
  - Call `quota_guard_checkpoint` with `workspace_dir`, `active_file`, `exact_code_tail` (the exact last 40–120 characters just written), `completed_summary`, `next_atomic_step`, and `verification_command`.
- **If in Claude Chat (no local filesystem):**
  - Output a copy-pasteable fenced block titled `### QUOTA-GUARD CHECKPOINT` containing:
    - Exact file path and function/component name
    - Exact last 5 lines written with `<<STOPPED_HERE>>` marking the exact character
    - Exact next character/line to write and verification step.

### 3. Exact Character-Level Resume Protocol
When the user asks to continue or runs `/quota-checkpoint-guard:resume`:
- **In Cowork / Desktop:** Call `quota_guard_resume` first to verify `SHA-256` file hashes and retrieve the exact `line`, `col`, `byte_offset`, and `HANDOFF.md`. Read the 20 lines around `last_anchor.line` and continue writing from the exact stopping character without rewriting completed code.
- **In Claude Chat:** Parse the pasted `QUOTA-GUARD CHECKPOINT` block and continue immediately from `<<STOPPED_HERE>>`.
