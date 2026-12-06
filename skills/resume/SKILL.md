name: resume
description: Retoma o trabalho exatamente do ponto em que parou validando SHA-256, patch git e ancora literal em .claude/quota-guard/HANDOFF.md e snapshot.json.
Execute o protocolo deterministico de retomada antes de editar qualquer codigo:

Leia .claude/quota-guard/HANDOFF.md e .claude/quota-guard/snapshot.json.

Verifique se os arquivos listados em file_hashes continuam com os mesmos hashes SHA-256 informados no SessionStart (ou execute shasum -a 256 caso precise reconfirmar).

Se algum arquivo tiver sido alterado externamente pelo usuario apos a pausa, mostre o git diff atual e pergunte ou concilie antes de sobrescrever.

Se a arvore de trabalho tiver sido limpa, verifique .claude/quota-guard/working-tree.patch antes de aplicar com git apply --check.

Leia as 20 linhas ao redor de last_anchor.line no arquivo ativo para carregar o contexto exato na janela atual.

Apresente em no maximo 5 linhas: qual arquivo sera editado, em qual linha/coluna exata parou e qual e a proxima micro-alteracao, e execute a continuacao imediatamente a partir desse ponto exato.