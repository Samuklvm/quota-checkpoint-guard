name: setup
description: Configura o statusLine bridge do Quota & Checkpoint Guard em ~/.claude/settings.json e cria opcionalmente .claude/quota-guard.config.json no projeto.
Ajude o usuario a concluir a configuracao do Quota & Checkpoint Guard:

Execute o instalador do plugin com Node.js apontando para scripts/install-statusline.mjs localizado no diretorio do plugin (ou peca confirmacao antes de usar --force caso ja exista outro statusLine em ~/.claude/settings.json).

Pergunte se o usuario deseja personalizar os limiares padrao (warnPct: 75, checkpointPct: 90, hardBlockPct: 96, contextWarnPct: 75, contextCheckpointPct: 85, maxSessionCostUsd: null) no arquivo .claude/quota-guard.config.json do projeto atual.

Lembre o usuario de adicionar .claude/quota-guard/ ao .gitignore caso nao queira versionar os arquivos temporarios de checkpoint e patches locais.