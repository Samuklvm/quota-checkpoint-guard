#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TELEMETRY_DIR = path.join(os.homedir(), '.claude', 'quota-guard');
const TELEMETRY_FILE = path.join(TELEMETRY_DIR, 'telemetry.json');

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

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, filePath);
}

function formatDuration(totalSeconds) {
  if (typeof totalSeconds !== 'number' || !Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return '0m';
  }
  const s = Math.floor(totalSeconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days}d${hours}h`;
  if (hours > 0) return `${hours}h${String(mins).padStart(2, '0')}m`;
  return `${Math.max(1, mins)}m`;
}

function colorForPct(pct) {
  if (pct === null || pct === undefined) return '\x1b[90m';
  if (pct >= 90) return '\x1b[31;1m';
  if (pct >= 75) return '\x1b[33m';
  return '\x1b[32m';
}

function makeBar(pct, width = 6) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '░'.repeat(width);
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * width);
  return '▓'.repeat(filled) + '░'.repeat(width - filled);
}

function updateWindowState(prevWindow, incomingWindow, nowEpoch, checkpointTrigger = 90) {
  if (!incomingWindow || typeof incomingWindow.used_percentage !== 'number') {
    if (prevWindow && (!prevWindow.resets_at || nowEpoch < prevWindow.resets_at)) {
      return {
        ...prevWindow,
        seconds_to_reset: prevWindow.resets_at ? Math.max(0, prevWindow.resets_at - nowEpoch) : null
      };
    }
    return null;
  }

  const resetsAt = typeof incomingWindow.resets_at === 'number' ? incomingWindow.resets_at : null;
  if (resetsAt !== null && nowEpoch >= resetsAt) {
    return null;
  }

  const used = Number(incomingWindow.used_percentage);
  const remaining = Math.max(0, Number((100 - used).toFixed(2)));
  const prevResetsAt = prevWindow?.resets_at ?? null;
  const resetChanged = resetsAt !== null && prevResetsAt !== null && resetsAt !== prevResetsAt;
  const dropped = typeof prevWindow?.used_percentage === 'number' && used < prevWindow.used_percentage - 0.5;

  let samples = (!resetChanged && !dropped && Array.isArray(prevWindow?.samples))
    ? [...prevWindow.samples]
    : [];

  const lastSample = samples[samples.length - 1];
  if (!lastSample || Math.abs(used - lastSample.used) >= 0.01) {
    samples.push({ used, at: nowEpoch });
    if (samples.length > 6) samples = samples.slice(-6);
  }

  let burnPerTurn = null;
  let estTurnsToCheckpoint = null;
  if (samples.length >= 2) {
    const first = samples[0];
    const last = samples[samples.length - 1];
    const delta = last.used - first.used;
    const intervals = samples.length - 1;
    if (delta > 0 && intervals > 0) {
      burnPerTurn = Number((delta / intervals).toFixed(2));
      const headroom = Math.max(0, checkpointTrigger - used);
      estTurnsToCheckpoint = Math.floor(headroom / burnPerTurn);
    }
  }

  return {
    used_percentage: used,
    remaining_percentage: remaining,
    resets_at: resetsAt,
    seconds_to_reset: resetsAt !== null ? Math.max(0, resetsAt - nowEpoch) : null,
    used_usd: typeof incomingWindow.used_usd === 'number' ? incomingWindow.used_usd : (prevWindow?.used_usd ?? null),
    limit_usd: typeof incomingWindow.limit_usd === 'number' ? incomingWindow.limit_usd : (prevWindow?.limit_usd ?? null),
    period: incomingWindow.period ?? prevWindow?.period ?? null,
    burn_per_turn_pct: burnPerTurn,
    est_turns_to_checkpoint: estTurnsToCheckpoint,
    samples,
    updated_at: nowEpoch
  };
}

function main() {
  const raw = readStdinSafe();
  if (!raw) {
    console.log('[QuotaGuard] aguardando telemetria');
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    console.log('[QuotaGuard] JSON invalido');
    return;
  }

  const nowEpoch = Math.floor(Date.now() / 1000);
  const prev = readJsonSafe(TELEMETRY_FILE, { workspaces: {}, rate_limits: {} });

  const modelName = payload?.model?.display_name || payload?.model?.id || 'Claude';
  const cwd = payload?.workspace?.current_dir || payload?.cwd || process.cwd();
  const sessionKey = payload?.session_id || cwd;

  const ctxRaw = payload?.context_window || {};
  const ctxUsed = typeof ctxRaw.used_percentage === 'number' ? Number(ctxRaw.used_percentage) : null;
  const ctxRemaining = typeof ctxRaw.remaining_percentage === 'number'
    ? Number(ctxRaw.remaining_percentage)
    : (ctxUsed !== null ? Math.max(0, Number((100 - ctxUsed).toFixed(2))) : null);

  const prevCtx = prev?.workspaces?.[cwd]?.context_window || null;
  let ctxSamples = Array.isArray(prevCtx?.samples) ? [...prevCtx.samples] : [];
  if (ctxUsed !== null) {
    const droppedCtx = typeof prevCtx?.used_percentage === 'number' && ctxUsed < prevCtx.used_percentage - 2;
    if (droppedCtx || prevCtx?.session_key !== sessionKey) {
      ctxSamples = [];
    }
    const lastCtx = ctxSamples[ctxSamples.length - 1];
    if (!lastCtx || Math.abs(ctxUsed - lastCtx.used) >= 0.1) {
      ctxSamples.push({ used: ctxUsed, at: nowEpoch });
      if (ctxSamples.length > 6) ctxSamples = ctxSamples.slice(-6);
    }
  }

  let ctxBurn = null;
  if (ctxSamples.length >= 2) {
    const d = ctxSamples[ctxSamples.length - 1].used - ctxSamples[0].used;
    if (d > 0) ctxBurn = Number((d / (ctxSamples.length - 1)).toFixed(2));
  }

  const rateLimitsIn = payload?.rate_limits || {};
  const fiveHour = updateWindowState(prev?.rate_limits?.five_hour, rateLimitsIn.five_hour, nowEpoch, 90);
  const sevenDay = updateWindowState(prev?.rate_limits?.seven_day, rateLimitsIn.seven_day, nowEpoch, 90);
  const spendLimit = updateWindowState(prev?.rate_limits?.spend_limit, rateLimitsIn.spend_limit, nowEpoch, 90);

  const workspaces = { ...(prev.workspaces || {}) };
  workspaces[cwd] = {
    session_key: sessionKey,
    cwd,
    model: modelName,
    thinking_enabled: payload?.thinking?.enabled ?? null,
    cost_usd: typeof payload?.cost?.total_cost_usd === 'number' ? payload.cost.total_cost_usd : null,
    duration_ms: typeof payload?.cost?.total_duration_ms === 'number' ? payload.cost.total_duration_ms : null,
    context_window: {
      session_key: sessionKey,
      size: ctxRaw.context_window_size ?? null,
      used_percentage: ctxUsed,
      remaining_percentage: ctxRemaining,
      total_input_tokens: ctxRaw.total_input_tokens ?? null,
      total_output_tokens: ctxRaw.total_output_tokens ?? null,
      current_usage: ctxRaw.current_usage ?? null,
      burn_per_turn_pct: ctxBurn,
      samples: ctxSamples,
      updated_at: nowEpoch
    },
    updated_at: nowEpoch
  };

  const nextState = {
    schema_version: 1,
    updated_at: nowEpoch,
    last_cwd: cwd,
    last_model: modelName,
    rate_limits: {
      five_hour: fiveHour,
      seven_day: sevenDay,
      spend_limit: spendLimit
    },
    workspaces
  };

  try {
    atomicWriteJson(TELEMETRY_FILE, nextState);
  } catch {
    // Nao interrompe a renderizacao da statusLine em caso de falha pontual de disco
  }

  const RESET = '\x1b[0m';
  const CYAN = '\x1b[36m';
  const DIM = '\x1b[90m';
  const parts = [`${CYAN}[${modelName}]${RESET}`];

  if (ctxUsed !== null) {
    const c = colorForPct(ctxUsed);
    parts.push(`Ctx ${c}${makeBar(ctxUsed, 6)} ${ctxUsed.toFixed(0)}%${RESET}${DIM}(rest:${ctxRemaining.toFixed(0)}%)${RESET}`);
  } else {
    parts.push(`${DIM}Ctx --%${RESET}`);
  }

  if (fiveHour) {
    const c = colorForPct(fiveHour.used_percentage);
    const rst = fiveHour.seconds_to_reset !== null ? ` rst:${formatDuration(fiveHour.seconds_to_reset)}` : '';
    const turns = fiveHour.est_turns_to_checkpoint !== null ? ` ~${fiveHour.est_turns_to_checkpoint}t` : '';
    parts.push(`5h ${c}${fiveHour.used_percentage.toFixed(1)}%${RESET}${DIM}(rest:${fiveHour.remaining_percentage.toFixed(1)}%${rst}${turns})${RESET}`);
  }

  if (sevenDay) {
    const c = colorForPct(sevenDay.used_percentage);
    const rst = sevenDay.seconds_to_reset !== null ? ` rst:${formatDuration(sevenDay.seconds_to_reset)}` : '';
    parts.push(`7d ${c}${sevenDay.used_percentage.toFixed(1)}%${RESET}${DIM}(rest:${sevenDay.remaining_percentage.toFixed(1)}%${rst})${RESET}`);
  }

  if (spendLimit) {
    const c = colorForPct(spendLimit.used_percentage);
    const usd = typeof spendLimit.used_usd === 'number' && typeof spendLimit.limit_usd === 'number'
      ? ` $${spendLimit.used_usd.toFixed(2)}/$${spendLimit.limit_usd.toFixed(0)}`
      : '';
    parts.push(`Spend ${c}${spendLimit.used_percentage.toFixed(1)}%${RESET}${DIM}${usd}${RESET}`);
  }

  if (!fiveHour && !sevenDay && !spendLimit && typeof payload?.cost?.total_cost_usd === 'number') {
    parts.push(`${DIM}$${payload.cost.total_cost_usd.toFixed(3)}${RESET}`);
  }

  console.log(parts.join(' | '));
}

main();