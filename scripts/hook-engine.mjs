#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TELEMETRY_FILE = path.join(os.homedir(), '.claude', 'quota-guard', 'telemetry.json');

const DEFAULT_CONFIG = {
  warnPct: 75,
  checkpointPct: 90,
  hardBlockPct: 96,
  contextWarnPct: 75,
  contextCheckpointPct: 85,
  maxSessionCostUsd: null,
  injectEveryTurnSummary: true
};

function readStdinSafe() {
  try {
    return fs.readFileSync(0, 'utf8').trim();
  } catch {
    return '';
  }
}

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
  const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, content, 'utf8');
  fs.renameSync(tmpFile, filePath);
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function formatDuration(totalSeconds) {
  if (typeof totalSeconds !== 'number' || !Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return '0m';
  }
  const s = Math.floor(totalSeconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m`;
  return `${Math.max(1, mins)}m`;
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

function loadLiveTelemetry(cwd) {
  const now = Math.floor(Date.now() / 1000);
  const raw = readJsonSafe(TELEMETRY_FILE, null);
  if (!raw) {
    return { available: false, maxQuotaPct: 0, ctxPct: 0, windows: {}, context: null };
  }

  const windows = {};
  for (const key of ['five_hour', 'seven_day', 'spend_limit']) {
    const w = raw?.rate_limits?.[key];
    if (w && typeof w.used_percentage === 'number') {
      if (!w.resets_at || now < w.resets_at) {
        windows[key] = {
          ...w,
          seconds_to_reset: w.resets_at ? Math.max(0, w.resets_at - now) : null
        };
      }
    }
  }

  let maxQuotaPct = 0;
  for (const w of Object.values(windows)) {
    if (w.used_percentage > maxQuotaPct) maxQuotaPct = w.used_percentage;
  }

  const ws = raw?.workspaces?.[cwd] || null;
  const ctxFresh = ws?.context_window && (now - (ws.context_window.updated_at || 0) <= 1800);
  const ctx = ctxFresh ? ws.context_window : null;
  const ctxPct = typeof ctx?.used_percentage === 'number' ? ctx.used_percentage : 0;

  return {
    available: Object.keys(windows).length > 0 || ctx !== null,
    maxQuotaPct,
    ctxPct,
    costUsd: ws?.cost_usd ?? null,
    model: ws?.model || raw.last_model || 'Claude',
    windows,
    context: ctx
  };
}

function formatTelemetryBanner(t, cfg) {
  if (!t.available) {
    return '[QuotaGuard] Telemetria aguardando primeira resposta de statusLine (ou sessao em API key sem rate_limits de assinatura).';
  }
  const segs = [];
  if (t.windows.five_hour) {
    const w = t.windows.five_hour;
    const rst = w.seconds_to_reset !== null ? `, reset em ${formatDuration(w.seconds_to_reset)}` : '';
    const turns = w.est_turns_to_checkpoint !== null ? `, ~${w.est_turns_to_checkpoint} turnos ate ${cfg.checkpointPct}%` : '';
    segs.push(`5h: ${w.used_percentage.toFixed(1)}% usado / ${w.remaining_percentage.toFixed(1)}% restante${rst}${turns}`);
  }
  if (t.windows.seven_day) {
    const w = t.windows.seven_day;
    const rst = w.seconds_to_reset !== null ? `, reset em ${formatDuration(w.seconds_to_reset)}` : '';
    segs.push(`7d: ${w.used_percentage.toFixed(1)}% usado / ${w.remaining_percentage.toFixed(1)}% restante${rst}`);
  }
  if (t.windows.spend_limit) {
    const w = t.windows.spend_limit;
    const usd = typeof w.used_usd === 'number' && typeof w.limit_usd === 'number'
      ? ` ($${w.used_usd.toFixed(2)}/$${w.limit_usd.toFixed(2)})`
      : '';
    segs.push(`Spend: ${w.used_percentage.toFixed(1)}% usado / ${w.remaining_percentage.toFixed(1)}% restante${usd}`);
  }
  if (t.context && typeof t.context.used_percentage === 'number') {
    const tokInfo = typeof t.context.size === 'number' ? ` de ${t.context.size} tokens` : '';
    segs.push(`Contexto: ${t.context.used_percentage.toFixed(1)}% usado / ${t.context.remaining_percentage.toFixed(1)}% restante${tokInfo}`);
  }
  if (cfg.maxSessionCostUsd && typeof t.costUsd === 'number') {
    const pct = (t.costUsd / cfg.maxSessionCostUsd) * 100;
    segs.push(`Orcamento sessao: $${t.costUsd.toFixed(3)}/$${cfg.maxSessionCostUsd.toFixed(2)} (${pct.toFixed(1)}%)`);
  }
  return `[QuotaGuard | ${t.model}] ${segs.join(' | ')}`;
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

function extractEditedPayload(input) {
  const ti = input?.tool_input || {};
  const filePath = ti.file_path || ti.path || ti.notebook_path || null;
  let snippetHint = '';
  if (Array.isArray(ti.edits) && ti.edits.length > 0) {
    snippetHint = ti.edits[ti.edits.length - 1]?.new_string || '';
  } else if (typeof ti.new_string === 'string') {
    snippetHint = ti.new_string;
  } else if (typeof ti.content === 'string') {
    snippetHint = ti.content.slice(-300);
  }
  return { filePath, snippetHint };
}

function captureSnapshot(cwd, reason, input) {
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

    const patchName = reason === 'pre-compact' ? 'pre-compact.patch' : 'working-tree.patch';
    atomicWriteFile(path.join(guardDir, patchName), combinedPatch);
    if (reason === 'pre-compact') {
      atomicWriteFile(path.join(guardDir, 'working-tree.patch'), combinedPatch);
    }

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

  const { filePath, snippetHint } = extractEditedPayload(input);
  let anchor = computeExactAnchor(cwd, filePath, snippetHint);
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
      // Ignora arquivos temporarios ou inacessiveis
    }
  }

  const snapshot = {
    schema_version: 1,
    captured_at: new Date().toISOString(),
    reason,
    cwd,
    git: { is_repo: isGit, branch, head_commit: headCommit },
    last_tool: input?.tool_name || null,
    transcript_path: input?.transcript_path || prevSnapshot?.transcript_path || null,
    modified_files: modifiedFiles,
    untracked_files: untrackedFiles,
    diff_hunks: diffHeaders,
    file_hashes: fileHashes,
    last_anchor: anchor || prevSnapshot?.last_anchor || null
  };

  atomicWriteFile(path.join(guardDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2));
  return snapshot;
}

function handleSessionStart(cwd) {
  const cfg = loadConfig(cwd);
  const t = loadLiveTelemetry(cwd);
  const banner = formatTelemetryBanner(t, cfg);

  const guardDir = path.join(cwd, '.claude', 'quota-guard');
  const handoffPath = path.join(guardDir, 'HANDOFF.md');
  const snapshot = readJsonSafe(path.join(guardDir, 'snapshot.json'), null);
  const hasHandoff = fs.existsSync(handoffPath);

  if (!hasHandoff && !snapshot) {
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `${banner}\n[QuotaGuard] Nenhum checkpoint pendente neste workspace.`
      }
    }));
    return;
  }

  const driftNotes = [];
  if (snapshot?.file_hashes) {
    for (const [rel, meta] of Object.entries(snapshot.file_hashes)) {
      const abs = path.resolve(cwd, rel);
      if (!fs.existsSync(abs)) {
        driftNotes.push(`- ${rel}: AUSENTE no disco (removido ou movido desde o snapshot)`);
        continue;
      }
      const curHash = sha256Buffer(fs.readFileSync(abs));
      if (curHash === meta.sha256) {
        driftNotes.push(`- ${rel}: INTACTO (SHA-256 ${curHash.slice(0, 12)})`);
      } else {
        driftNotes.push(`- ${rel}: MODIFICADO EXTERNAMENTE (salvo ${meta.sha256.slice(0, 12)}, atual ${curHash.slice(0, 12)})`);
      }
    }
  }

  const anchorLines = [];
  if (snapshot?.last_anchor) {
    const a = snapshot.last_anchor;
    anchorLines.push(
      `ULTIMA ANCORA DETERMINISTICA (${snapshot.captured_at}):`,
      `Arquivo: ${a.file} | Linha: ${a.line} | Coluna: ${a.col} | Byte offset: ${a.byte_offset} | Match unico: ${a.anchor_unique ? 'sim' : 'nao'} | SHA-256: ${a.sha256}`,
      `Trecho exato ate o cursor:\n${a.context_lines.join('\n')}`
    );
  }

  let handoffExcerpt = '';
  if (hasHandoff) {
    const rawHandoff = fs.readFileSync(handoffPath, 'utf8');
    handoffExcerpt = rawHandoff.length > 6000
      ? `${rawHandoff.slice(0, 6000)}\n... [truncado; leia ${handoffPath} completo]`
      : rawHandoff;
  }

  const contextMsg = [
    banner,
    '[QuotaGuard] ESTADO DE RETOMADA DETECTADO:',
    driftNotes.length ? `Integridade dos arquivos:\n${driftNotes.join('\n')}` : '',
    anchorLines.join('\n'),
    handoffExcerpt ? `--- CONTEUDO DE .claude/quota-guard/HANDOFF.md ---\n${handoffExcerpt}` : '',
    'INSTRUCAO DE RETOMADA: Se o usuario pedir para continuar (ou usar /quota-checkpoint-guard:resume), valide a integridade acima e retome exatamente do ponto indicado sem reescrever partes ja concluidas.'
  ].filter(Boolean).join('\n\n');

  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: contextMsg
    }
  }));
}

function handleUserPromptSubmit(cwd) {
  const cfg = loadConfig(cwd);
  const t = loadLiveTelemetry(cwd);
  const banner = formatTelemetryBanner(t, cfg);

  const costRatioPct = (cfg.maxSessionCostUsd && typeof t.costUsd === 'number')
    ? (t.costUsd / cfg.maxSessionCostUsd) * 100
    : 0;
  const effectiveQuotaPct = Math.max(t.maxQuotaPct, costRatioPct);

  let directive = '';
  if (effectiveQuotaPct >= cfg.checkpointPct || t.ctxPct >= cfg.contextCheckpointPct) {
    directive = [
      `ALERTA CRITICO DE LIMITE IMINENTE (Cota: ${effectiveQuotaPct.toFixed(1)}% | Contexto: ${t.ctxPct.toFixed(1)}%).`,
      'PROIBIDO iniciar novas funcionalidades ou refatoracoes amplas.',
      'Execute IMEDIATAMENTE o protocolo de checkpoint: salve/atualize .claude/quota-guard/HANDOFF.md com:',
      '1) Objetivo atual e itens concluidos;',
      '2) Arquivo exato, linha, coluna e ultimo caractere/simbolo escrito;',
      '3) Proximo micro-passo exato de codigo e comando de verificacao.'
    ].join(' ');
  } else if (effectiveQuotaPct >= cfg.warnPct || t.ctxPct >= cfg.contextWarnPct) {
    directive = `ATENCAO DE CONSUMO (Cota: ${effectiveQuotaPct.toFixed(1)}% | Contexto: ${t.ctxPct.toFixed(1)}%). Trabalhe em incrementos pequenos e mantenha .claude/quota-guard/HANDOFF.md atualizado ao concluir cada etapa.`;
  } else if (!cfg.injectEveryTurnSummary) {
    return;
  }

  const additionalContext = directive ? `${banner}\n${directive}` : banner;
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext
    }
  }));
}

function handlePreToolUse(cwd, input) {
  const cfg = loadConfig(cwd);
  const overridePath = path.join(cwd, '.claude', 'quota-guard', 'OVERRIDE');
  if (fs.existsSync(overridePath)) return;

  const t = loadLiveTelemetry(cwd);
  const costRatioPct = (cfg.maxSessionCostUsd && typeof t.costUsd === 'number')
    ? (t.costUsd / cfg.maxSessionCostUsd) * 100
    : 0;
  const effectiveQuotaPct = Math.max(t.maxQuotaPct, costRatioPct);

  if (effectiveQuotaPct < cfg.hardBlockPct) return;

  const toolName = input?.tool_name || '';
  const targetPath = input?.tool_input?.file_path || input?.tool_input?.path || input?.tool_input?.notebook_path || '';
  const guardDir = path.resolve(cwd, '.claude', 'quota-guard');
  const resolvedTarget = targetPath ? path.resolve(cwd, targetPath) : '';

  const isWritingInsideGuard = resolvedTarget && (
    resolvedTarget === guardDir || resolvedTarget.startsWith(guardDir + path.sep)
  );

  if (isWritingInsideGuard) return;

  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'].includes(toolName)) {
    const reason = [
      `[QuotaGuard HARD GUARD] Cota atingiu ${effectiveQuotaPct.toFixed(1)}% (teto de seguranca: ${cfg.hardBlockPct}%).`,
      `Ferramenta ${toolName} bloqueada para preservar os ultimos ${(100 - effectiveQuotaPct).toFixed(1)}% exclusivamente para gravar .claude/quota-guard/HANDOFF.md.`,
      `Salve o HANDOFF.md agora ou crie ${overridePath} para liberar manualmente.`
    ].join(' ');

    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason
      }
    }));
  }
}

function handlePostToolUse(cwd, input) {
  const snapshot = captureSnapshot(cwd, 'post-tool-use', input);
  const cfg = loadConfig(cwd);
  const t = loadLiveTelemetry(cwd);

  const costRatioPct = (cfg.maxSessionCostUsd && typeof t.costUsd === 'number')
    ? (t.costUsd / cfg.maxSessionCostUsd) * 100
    : 0;
  const effectiveQuotaPct = Math.max(t.maxQuotaPct, costRatioPct);

  if (effectiveQuotaPct >= cfg.checkpointPct || t.ctxPct >= cfg.contextCheckpointPct) {
    const anchorStr = snapshot?.last_anchor
      ? `${snapshot.last_anchor.file}:${snapshot.last_anchor.line}:${snapshot.last_anchor.col}`
      : 'snapshot salvo';
    const msg =
      `[QuotaGuard CRITICO] Cota=${effectiveQuotaPct.toFixed(1)}% Contexto=${t.ctxPct.toFixed(1)}%. ` +
      `Snapshot deterministico salvo (${anchorStr}). Atualize .claude/quota-guard/HANDOFF.md imediatamente antes de encerrar.`;
    console.log(JSON.stringify({ systemMessage: msg }));
  }
}

function main() {
  const event = process.argv[2] || '';
  const raw = readStdinSafe();
  let input = {};
  if (raw) {
    try {
      input = JSON.parse(raw);
    } catch {
      input = {};
    }
  }

  const cwd = input?.cwd || input?.workspace?.current_dir || process.cwd();

  switch (event) {
    case 'SessionStart':
      handleSessionStart(cwd);
      break;
    case 'UserPromptSubmit':
      handleUserPromptSubmit(cwd);
      break;
    case 'PreToolUse':
      handlePreToolUse(cwd, input);
      break;
    case 'PostToolUse':
      handlePostToolUse(cwd, input);
      break;
    case 'PreCompact':
      captureSnapshot(cwd, 'pre-compact', input);
      break;
    case 'Stop':
      captureSnapshot(cwd, 'stop', input);
      break;
    case 'SessionEnd':
      captureSnapshot(cwd, 'session-end', input);
      break;
    default:
      break;
  }
}

main();