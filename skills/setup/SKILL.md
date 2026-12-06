---
name: setup
description: Initialize optional .claude/quota-guard.config.json thresholds and configure .gitignore for Quota & Checkpoint Guard in the current project.
---

Help the user configure **Quota & Checkpoint Guard** in the active workspace:

1. Ask if the user wants to customize the default thresholds (`warnPct: 75`, `checkpointPct: 90`, `hardBlockPct: 96`, `contextWarnPct: 75`, `contextCheckpointPct: 85`) in `.claude/quota-guard.config.json`.
2. If requested, write `.claude/quota-guard.config.json` in the project root using your file writing tool.
3. Recommend adding `.claude/quota-guard/` to the project's `.gitignore` so local handoff snapshots stay out of git commits.