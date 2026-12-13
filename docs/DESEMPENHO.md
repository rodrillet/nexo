# Desempenho do Kanban

## Como reproduzir

Use Node.js 24, as dependências do projeto e os executáveis `initdb`, `pg_ctl` e `createdb` no `PATH`. Na raiz do repositório, execute `npm run benchmark`. Para ver os planos PostgreSQL completos em JSON, use `NEXO_EXPLAIN=1 npm run benchmark`.

O teste cria um PostgreSQL temporário em `/tmp/nexo-tests.XXXXXXXX`, acessível apenas por socket Unix. Ao terminar, encerra esse banco e remove a pasta. O script recusa execução fora desse ambiente. A carga usa apenas dados sintéticos.

- **Cenário** — um projeto com quatro colunas de mesmo tamanho, um agente e 100, 1.000 e 5.000 tarefas. Cada tarefa tem uma descrição curta, duas etapas, duas etiquetas, três notas, duas sessões encerradas e um registro inicial de atividade.
- **Medição** — após `ANALYZE`, o teste mede os bytes UTF-8 do JSON sem compactação dos dois métodos, antes de qualquer edição naquele tamanho. Em seguida mede a leitura completa e a resumida, nessa ordem. Cada método tem uma leitura de aquecimento e 20 amostras sequenciais por operação. O p50 corresponde ao 10º valor em ordem crescente e o p95 ao 19º.
- **Abrir** — ler o quadro no `Store` e serializar o resultado em JSON no Node.js.
- **Salvar e recarregar** — alternar a prioridade da mesma tarefa entre alta e média com `updateTask`, reler o quadro e serializá-lo. Fora do cronômetro, o teste confere se a versão retornada corresponde à edição.
- **Planos** — o script captura as consultas reais do método de leitura e as repete separadamente com `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`. O resumo mostra as três subconsultas mais lentas, quando disponíveis.

O teste mede o acesso ao banco local e a serialização. O tempo percebido no aplicativo depende também da conexão, do HTTP, do WebKit e da renderização. A quantidade de texto, a atividade concorrente e a distribuição das tarefas entre projetos também afetam os resultados.

## Comparação

Com 5.000 tarefas, o resumo reduziu o JSON em **59,1%** e o tempo mediano de abertura em **65,1%**. O teste confirma que as tarefas e sua ordem são idênticas nos dois métodos. O resumo mantém a contagem de três notas por tarefa e omite o texto das notas e as sessões encerradas. Como a carga só inclui sessões encerradas, a lista de sessões no resumo deve ficar vazia.

Medição em 13 de dezembro de 2026, macOS em Apple M4 com 16 GB, Node.js 24.22.1 e PostgreSQL 17.12. Os tempos estão em milissegundos. As datas geradas e a carga da máquina podem causar pequenas variações entre execuções.

| Tarefas | Método         | JSON em bytes | Abrir p50 | Abrir p95 | Salvar e recarregar p50 | Salvar e recarregar p95 |
| ------: | :------------- | ------------: | --------: | --------: | ----------------------: | ----------------------: |
|     100 | `board`        |       305.430 |      4,44 |      6,63 |                    5,60 |                    8,46 |
|     100 | `boardSummary` |       145.022 |      1,87 |      2,34 |                    2,49 |                    3,27 |
|   1.000 | `board`        |     2.749.602 |     32,36 |     37,25 |                   33,50 |                   38,33 |
|   1.000 | `boardSummary` |     1.140.489 |     10,87 |     13,61 |                   11,59 |                   15,15 |
|   5.000 | `board`        |    13.646.574 |    163,47 |    173,60 |                  163,68 |                  175,33 |
|   5.000 | `boardSummary` |     5.578.703 |     57,13 |     69,19 |                   56,97 |                   65,18 |

## Planos de execução

Cada método agrega o quadro em uma consulta. A tabela apresenta uma execução adicional por método e tamanho, com as três agregações mais caras de cada plano. Os tempos de agregação incluem a leitura das relações necessárias. Nenhum dos seis planos gravou blocos temporários.

| Tarefas | Método         | Consulta (ms) | Tarefas (ms) | Notas (ms) | Sessões (ms) | Atividade (ms) | Blocos em cache |
| ------: | :------------- | ------------: | -----------: | ---------: | -----------: | -------------: | --------------: |
|     100 | `board`        |          2,62 |         1,24 |       0,41 |         0,74 |              — |             138 |
|     100 | `boardSummary` |          0,76 |         0,45 |       0,09 |            — |           0,16 |              31 |
|   1.000 | `board`        |         23,83 |        12,47 |       3,62 |         7,42 |              — |           1.296 |
|   1.000 | `boardSummary` |          6,17 |         4,88 |       0,94 |            — |           0,18 |             198 |
|   5.000 | `board`        |        123,68 |        66,39 |      20,00 |        36,32 |              — |           6.490 |
|   5.000 | `boardSummary` |         34,33 |        28,96 |       4,83 |            — |           0,18 |             989 |

Com 5.000 tarefas, a leitura completa percorreu as tabelas de tarefas, sessões e notas em sequência. O projeto ocupava toda a base. Agregar 10.000 sessões encerradas e 15.000 notas consumiu 56,32 ms. No resumo, contar as 15.000 notas levou 4,83 ms. A atividade usou o índice para recuperar os registros mais recentes. A agregação das próprias tarefas ainda é o trabalho mais caro do quadro resumido.
