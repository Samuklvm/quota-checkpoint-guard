#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
const bridgePath = path.resolve(__dirname, 'statusline-bridge.mjs');
const force = process.argv.includes('--force');

fs.mkdirSync(path.dirname(settingsPath), { recursive: true });

let settings = {};
if (fs.existsSync(settingsPath)) {
  const raw = fs.readFileSync(settingsPath, 'utf8');
  settings = JSON.parse(raw);
  const backupPath = `${settingsPath}.bak.${Date.now()}`;
  fs.writeFileSync(backupPath, raw, 'utf8');
}

const desiredCommand = `node "${bridgePath}"`;

if (settings.statusLine && settings.statusLine.command !== desiredCommand && !force) {
  console.error(
    `Ja existe um statusLine configurado em ${settingsPath}: ${JSON.stringify(settings.statusLine)}\n` +
    `Rode novamente com --force para substituir (um backup automatico foi criado).`
  );
  process.exit(1);
}

settings.statusLine = {
  type: 'command',
  command: desiredCommand
};

const tmp = `${settingsPath}.tmp.${process.pid}`;
fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', 'utf8');
fs.renameSync(tmp, settingsPath);

console.log(`statusLine configurado com sucesso em ${settingsPath}`);
console.log(`Comando: ${desiredCommand}`);