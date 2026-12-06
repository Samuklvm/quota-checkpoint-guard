name: checkpoint
description: Salva todo o progresso atual, decisoes tecnicas e o ponto exato em codigo (arquivo, linha, coluna, SHA-256 e proxima letra/instrucao) em .claude/quota-guard/HANDOFF.md antes que o limite de uso ou contexto se esgote.
Execute o protocolo abaixo imediatamente usando as ferramentas de leitura e escrita de arquivos:

Leia .claude/quota-guard/snapshot.json no diretorio atual (se existir) e ~/.claude/quota-guard/telemetry.json para obter os percentuais reais das janelas de 5h, 7d e contexto.

Se necessario, verifique rapidamente git status --short (sem rodar suites pesadas de testes que consumam cota).

Crie ou sobrescreva .claude/quota-guard/HANDOFF.md exatamente com as seguintes secoes objetivas:

Telemetria no Momento da Pausa: percentuais exatos usados/restantes de 5h, 7d, contexto e horario previsto de reset.

Objetivo Global e Progresso Concluido: lista curta do que ja esta implementado e validado.

Ponto Exato de Parada no Codigo:

Caminho completo do arquivo ativo

Linha, coluna e byte_offset obtidos de snapshot.json

Hash SHA-256 registrado

Bloco literal de 5 linhas anteriores e a linha exata onde a edicao parou, marcando explicitamente <<PAROU_AQUI>> apenas dentro deste documento de handoff (nunca dentro do codigo-fonte!).

Proximo Passo Atomico Exato: o trecho exato de codigo ou edicao imediata a escrever assim que retomar, seguido do comando de teste/build que deve ser executado logo apos.

Decisoes e Armadilhas: restricoes descobertas ou arquivos que nao devem ser alterados.

Informe ao usuario de forma concisa que o checkpoint foi gravado, indicando o arquivo, linha, coluna exatos e quanto restou de cota para retomada segura.