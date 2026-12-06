#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TELEMETRY_FILE = path.join(os.homedir(), '.claude', 'quota-guard', 'telemetry.json');
const COWORK_STATE_FILE = path.join(os.homedir(), '.claude', 'quota-guard', 'cowork-session.json');

const DEFAULT_CONFIG = {
  warnPct: 75,
  checkpointPct: 90,
  hardBlockPct: 96,
  contextWarnPct: 75,
  contextCheckpointPct: 85,
  coworkSoftTurnBudget: 28
};

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function execGit(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000
    });
  } catch {
    return null;
  }
}

function loadConfig(cwd) {
  const custom = readJsonSafe(path.join(cwd, '.claude', 'quota-guard.config.json'), {});
  return { ...DEFAULT_CONFIG, ...custom };
}

function computeExactAnchor(cwd, filePath, snippetHint) {
  if (!filePath) return null;
  const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
  if (!fs.existsSync(resolved)) return null;

  let buf;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;
    buf = fs.readFileSync(resolved);
  } catch {
    return null;
  }

  const text = buf.toString('utf8');
  const lines = text.split('\n');
  const relPath = path.relative(cwd, resolved) || resolved;
  const hash = sha256Buffer(buf);

  let endCharIndex = text.length;
  let matchFound = false;
  let anchorUnique = false;

  if (snippetHint && typeof snippetHint === 'string' && snippetHint.length > 0) {
    const firstIdx = text.indexOf(snippetHint);
    const lastIdx = text.lastIndexOf(snippetHint);
    if (lastIdx !== -1) {
      endCharIndex = lastIdx + snippetHint.length;
      matchFound = true;
      anchorUnique = firstIdx === lastIdx;
    }
  }

  const prefix = text.slice(0, endCharIndex);
  const prefixLines = prefix.split('\n');
  const line = prefixLines.length;
  const col = prefixLines[prefixLines.length - 1].length + 1;
  const byteOffset = Buffer.byteLength(prefix, 'utf8');

  const startCtxLine = Math.max(0, line - 6);
  const contextWindowLines = lines
    .slice(startCtxLine, line)
    .map((ln, i) => `${startCtxLine + i + 1}: ${ln}`);

  const exactTailChars = prefix.slice(Math.max(0, prefix.length - 80));

  return {
    file: relPath,
    sha256: hash,
    total_lines: lines.length,
    total_bytes: buf.length,
    anchor_matched_tool_payload: matchFound,
    anchor_unique: anchorUnique,
    line,
    col,
    byte_offset: byteOffset,
    exact_tail_before_cursor: exactTailChars,
    context_lines: contextWindowLines
  };
}

function captureWorkspaceSnapshot(cwd, reason, activeFile = null, snippetHint = null) {
  const guardDir = path.join(cwd, '.claude', 'quota-guard');
  fs.mkdirSync(guardDir, { recursive: true });

  const prevSnapshot = readJsonSafe(path.join(guardDir, 'snapshot.json'), {});
  const isGit = execGit(cwd, ['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';

  let branch = null;
  let headCommit = null;
  let modifiedFiles = [];
  let untrackedFiles = [];
  let diffHeaders = [];

  if (isGit) {
    branch = execGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || null;
    headCommit = execGit(cwd, ['rev-parse', 'HEAD'])?.trim() || null;

    const trackedDiff = execGit(cwd, ['diff', 'HEAD', '--binary']) || '';
    const stagedDiff = execGit(cwd, ['diff', '--cached', '--binary']) || '';
    const combinedPatch = trackedDiff || stagedDiff;
    atomicWriteFile(path.join(guardDir, 'working-tree.patch'), combinedPatch);

    const changedRaw = execGit(cwd, ['diff', 'HEAD', '--name-only']) || '';
    const untrackedRaw = execGit(cwd, ['ls-files', '--others', '--exclude-standard']) || '';
    modifiedFiles = changedRaw.split('\n').map((s) => s.trim()).filter(Boolean);
    untrackedFiles = untrackedRaw.split('\n').map((s) => s.trim()).filter(Boolean)
      .filter((f) => !f.startsWith('.claude/quota-guard/'));

    const hunksRaw = execGit(cwd, ['diff', 'HEAD', '-U0']) || '';
    diffHeaders = hunksRaw
      .split('\n')
      .filter((l) => l.startsWith('diff --git ') || l.startsWith('@@ '))
      .slice(0, 60);
  }

  let anchor = computeExactAnchor(cwd, activeFile, snippetHint);
  if (!anchor && prevSnapshot?.last_anchor?.file) {
    anchor = computeExactAnchor(cwd, prevSnapshot.last_anchor.file, null);
  }

  const trackedForHash = new Set([...modifiedFiles, ...untrackedFiles]);
  if (anchor?.file) trackedForHash.add(anchor.file);

  const fileHashes = {};
  for (const rel of trackedForHash) {
    const abs = path.resolve(cwd, rel);
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        const buf = fs.readFileSync(abs);
        fileHashes[rel] = {
          sha256: sha256Buffer(buf),
          bytes: buf.length
        };
      }
    } catch {
      // Ignora arquivos inacessiveis
    }
  }

  const snapshot = {
    schema_version: 1,
    captured_at: new Date().toISOString(),
    reason,
    cwd,
    git: { is_repo: isGit, branch, head_commit: headCommit },
    modified_files: modifiedFiles,
    untracked_files: untrackedFiles,
    diff_hunks: diffHeaders,
    file_hashes: fileHashes,
    last_anchor: anchor || prevSnapshot?.last_anchor || null
  };

  atomicWriteFile(path.join(guardDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2));
  return snapshot;
}

function getUnifiedStatus(cwd, reportedQuotaPct = null) {
  const now = Math.floor(Date.now() / 1000);
  const cfg = loadConfig(cwd);
  const cliTelemetry = readJsonSafe(TELEMETRY_FILE, null);
  const coworkState = readJsonSafe(COWORK_STATE_FILE, {
    turns: 0,
    estimated_chars: 0,
    manual_quota_used_pct: null,
    manual_updated_at: null,
    started_at: now
  });

  coworkState.turns = (coworkState.turns || 0) + 1;
  if (typeof reportedQuotaPct === 'number' && Number.isFinite(reportedQuotaPct)) {
    coworkState.manual_quota_used_pct = Math.max(0, Math.min(100, reportedQuotaPct));
    coworkState.manual_updated_at = now;
  }
  atomicWriteFile(COWORK_STATE_FILE, JSON.stringify(coworkState, null, 2));

  const cliFresh = cliTelemetry && (now - (cliTelemetry.updated_at || 0) <= 1800);
  const fiveHour = cliFresh ? cliTelemetry?.rate_limits?.five_hour : null;
  const sevenDay = cliFresh ? cliTelemetry?.rate_limits?.seven_day : null;
  const ctxWindow = cliFresh ? cliTelemetry?.workspaces?.[cwd]?.context_window : null;

  const heuristicPct = Math.min(100, Number(((coworkState.turns / cfg.coworkSoftTurnBudget) * 100).toFixed(1)));
  const effectivePct = typeof coworkState.manual_quota_used_pct === 'number'
    ? coworkState.manual_quota_used_pct
    : (fiveHour?.used_percentage ?? heuristicPct);

  let level = 'OK';
  if (effectivePct >= cfg.hardBlockPct) level = 'HARD_STOP_SAVE_ONLY';
  else if (effectivePct >= cfg.checkpointPct) level = 'CHECKPOINT_NOW';
  else if (effectivePct >= cfg.warnPct) level = 'WARN_SMALL_STEPS';

  const handoffExists = fs.existsSync(path.join(cwd, '.claude', 'quota-guard', 'HANDOFF.md'));
  const snapshot = readJsonSafe(path.join(cwd, '.claude', 'quota-guard', 'snapshot.json'), null);

  return {
    environment: cliFresh ? 'claude-code-telemetry-synced' : 'cowork-mcp-local-tracker',
    status_level: level,
    thresholds: cfg,
    quota_estimate: {
      used_percentage: effectivePct,
      remaining_percentage: Number((100 - effectivePct).toFixed(1)),
      source: typeof coworkState.manual_quota_used_pct === 'number'
        ? 'user-reported-settings-usage'
        : (fiveHour ? 'claude-code-statusline-5h' : 'cowork-turn-burn-heuristic'),
      cowork_session_turns: coworkState.turns,
      five_hour_window: fiveHour || null,
      seven_day_window: sevenDay || null,
      context_window: ctxWindow || null
    },
    checkpoint_state: {
      handoff_exists: handoffExists,
      last_anchor: snapshot?.last_anchor || null,
      captured_at: snapshot?.captured_at || null
    }
  };
}

function writeCheckpointHandoff(args) {
  const cwd = args.workspace_dir || process.cwd();
  const snapshot = captureWorkspaceSnapshot(
    cwd,
    'mcp-checkpoint',
    args.active_file || null,
    args.exact_code_tail || null
  );

  const status = getUnifiedStatus(cwd, args.reported_quota_used_pct ?? null);
  const anchor = snapshot.last_anchor;

  const anchorBlock = anchor
    ? [
        `- **File:** \`${anchor.file}\``,
        `- **Exact Position:** Line \`${anchor.line}\`, Column \`${anchor.col}\`, UTF-8 Byte Offset \`${anchor.byte_offset}\``,
        `- **SHA-256:** \`${anchor.sha256}\``,
        `- **Unique Anchor Match:** ${anchor.anchor_unique ? 'Yes' : 'No (verify surrounding lines)'}`,
        '',
        '```text',
        ...anchor.context_lines,
        '```'
      ].join('\n')
    : '- No active file anchor recorded yet.';

  const handoffMd = [
    '# Quota & Checkpoint Guard — Deterministic Handoff',
    '',
    `- **Saved At:** ${snapshot.captured_at}`,
    `- **Environment:** ${status.environment}`,
    `- **Quota Used / Remaining:** ${status.quota_estimate.used_percentage}% used / ${status.quota_estimate.remaining_percentage}% remaining (${status.quota_estimate.source})`,
    `- **Git Branch / HEAD:** ${snapshot.git.branch || 'N/A'} (${snapshot.git.head_commit || 'N/A'})`,
    '',
    '## 1. Objective & Completed Work',
    args.completed_summary || 'In-progress implementation checkpointed before limit.',
    '',
    '## 2. Exact Stopping Point in Code',
    anchorBlock,
    '',
    '## 3. Exact Next Atomic Step',
    args.next_atomic_step || 'Continue editing directly from the saved line and column above.',
    '',
    '## 4. Verification Command',
    `\`${args.verification_command || 'git diff --stat'}\``
  ].join('\n');

  const handoffPath = path.join(cwd, '.claude', 'quota-guard', 'HANDOFF.md');
  atomicWriteFile(handoffPath, handoffMd + '\n');

  return {
    saved: true,
    handoff_path: handoffPath,
    snapshot_path: path.join(cwd, '.claude', 'quota-guard', 'snapshot.json'),
    last_anchor: anchor,
    quota_estimate: status.quota_estimate
  };
}

function verifyAndResume(cwd) {
  const guardDir = path.join(cwd, '.claude', 'quota-guard');
  const handoffPath = path.join(guardDir, 'HANDOFF.md');
  const snapshot = readJsonSafe(path.join(guardDir, 'snapshot.json'), null);
  const handoffContent = fs.existsSync(handoffPath) ? fs.readFileSync(handoffPath, 'utf8') : null;

  if (!snapshot && !handoffContent) {
    return {
      has_checkpoint: false,
      message: 'No .claude/quota-guard/HANDOFF.md or snapshot.json found in this workspace.'
    };
  }

  const integrity = [];
  if (snapshot?.file_hashes) {
    for (const [rel, meta] of Object.entries(snapshot.file_hashes)) {
      const abs = path.resolve(cwd, rel);
      if (!fs.existsSync(abs)) {
        integrity.push({ file: rel, status: 'MISSING' });
        continue;
      }
      const curHash = sha256Buffer(fs.readFileSync(abs));
      integrity.push({
        file: rel,
        status: curHash === meta.sha256 ? 'INTACT' : 'MODIFIED_EXTERNALLY',
        saved_sha256: meta.sha256,
        current_sha256: curHash
      });
    }
  }

  return {
    has_checkpoint: true,
    integrity,
    last_anchor: snapshot?.last_anchor || null,
    modified_files: snapshot?.modified_files || [],
    untracked_files: snapshot?.untracked_files || [],
    handoff_markdown: handoffContent
  };
}

const TOOLS = [
  {
    name: 'quota_guard_status',
    description: 'Check current usage quota estimate, remaining margin, burn rate, and active checkpoint status in Cowork or Claude Code.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_dir: {
          type: 'string',
          description: 'Absolute path to the active project folder (defaults to current working directory).'
        },
        reported_quota_used_pct: {
          type: 'number',
          description: 'Optional exact usage percentage (0-100) read from Claude Settings > Usage to calibrate remaining budget.'
        }
      }
    }
  },
  {
    name: 'quota_guard_checkpoint',
    description: 'Save a deterministic code snapshot (SHA-256 hashes, git diff patch, exact file, line, column, byte offset, and HANDOFF.md) before quota or context runs out.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_dir: {
          type: 'string',
          description: 'Absolute path to the active project folder.'
        },
        active_file: {
          type: 'string',
          description: 'Relative or absolute path of the file currently being edited.'
        },
        exact_code_tail: {
          type: 'string',
          description: 'Exact last snippet/characters just written in active_file to locate exact line, column, and byte offset.'
        },
        completed_summary: {
          type: 'string',
          description: 'Concise summary of what has been completed and verified so far.'
        },
        next_atomic_step: {
          type: 'string',
          description: 'Exact next code edit or character sequence to write upon resuming.'
        },
        verification_command: {
          type: 'string',
          description: 'Command to run after resuming to validate the code.'
        },
        reported_quota_used_pct: {
          type: 'number',
          description: 'Optional current usage percentage (0-100).'
        }
      },
      required: ['completed_summary', 'next_atomic_step']
    }
  },
  {
    name: 'quota_guard_resume',
    description: 'Verify SHA-256 file integrity against the saved snapshot and load exact stopping coordinates (file, line, column, byte offset) from HANDOFF.md.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_dir: {
          type: 'string',
          description: 'Absolute path to the active project folder.'
        }
      }
    }
  }
];

function sendMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function handleRequest(req) {
  if (!req || typeof req !== 'object') return;
  const { id, method, params } = req;

  if (method === 'notifications/initialized' || id === undefined) {
    return;
  }

  if (method === 'initialize') {
    sendMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: {
          name: 'quota-checkpoint-guard',
          version: '1.1.0'
        }
      }
    });
    return;
  }

  if (method === 'ping') {
    sendMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    const cwd = args.workspace_dir || process.cwd();

    try {
      let payload;
      if (toolName === 'quota_guard_status') {
        payload = getUnifiedStatus(cwd, args.reported_quota_used_pct);
      } else if (toolName === 'quota_guard_checkpoint') {
        payload = writeCheckpointHandoff(args);
      } else if (toolName === 'quota_guard_resume') {
        payload = verifyAndResume(cwd);
      } else {
        sendMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` }
        });
        return;
      }

      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2)
            }
          ]
        }
      });
    } catch (err) {
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `QuotaGuard MCP Error: ${err.message}` }]
        }
      });
    }
    return;
  }

  sendMessage({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not supported: ${method}` }
  });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  while (true) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd !== -1 && buffer.slice(0, headerEnd).toLowerCase().includes('content-length:')) {
      const header = buffer.slice(0, headerEnd);
      const match = header.match(/content-length:\s*(\d+)/i);
      if (!match) {
        buffer = buffer.slice(headerEnd + 4);
        continue;
      }
      const len = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (Buffer.byteLength(buffer.slice(bodyStart), 'utf8') < len) break;
      const bodyBuf = Buffer.from(buffer.slice(bodyStart), 'utf8');
      const jsonStr = bodyBuf.subarray(0, len).toString('utf8');
      buffer = bodyBuf.subarray(len).toString('utf8');
      try {
        handleRequest(JSON.parse(jsonStr));
      } catch {
        // Ignora frame malformado
      }
      continue;
    }

    const nlIndex = buffer.indexOf('\n');
    if (nlIndex === -1) break;
    const line = buffer.slice(0, nlIndex).trim();
    buffer = buffer.slice(nlIndex + 1);
    if (!line) continue;
    try {
      handleRequest(JSON.parse(line));
    } catch {
      // Ignora linha invalida
    }
  }
});
