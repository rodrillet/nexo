# GitHub no Nexo 0.3

## Conectar um projeto

1. Configure o repositório como `dono/repositório` nas propriedades do projeto.
2. Para repositórios privados, entre na conta pelo GitHub CLI com `gh auth login`. O Nexo também aceita `GITHUB_TOKEN` e `GH_TOKEN`, nessa ordem antes do CLI. O botão de verificação de acesso mostra a conta disponível.
3. Abra **GitHub** no cabeçalho. Confira a branch padrão, execuções do Actions, verificações, issues e PRs abertos, marcos e versões.
4. Inclua a chave da tarefa em commits, branches ou textos de PR e issue. Para a tarefa `ORB-08`, tanto `ORB-8` quanto `feature/orb-08-exportacao` são reconhecidos. Uma referência a `#42` usa a issue ou o PR já relacionado ao projeto.
5. Em **GitHub** dentro da tarefa, consulte os vínculos, abra a origem e expanda **Revisões e verificações**. É possível adicionar manualmente URLs HTTPS do próprio repositório, como `/commit/abcdef1`, `/pull/12`, `/issues/42`, `/issues/42#issuecomment-555` ou `/pull/12#discussion_r777`. O Nexo valida o objeto na API e expande o SHA curto.

Os eventos são associados às tarefas pelas referências descritas acima. Uma URL pode aparecer em várias tarefas. Vincular manualmente uma issue cria um registro de atividade. A issue principal, usada nas publicações, é definida ao importar ou publicar uma tarefa.

## O que muda com cada operação

| Operação | Ferramenta MCP | Efeito |
| --- | --- | --- |
| Consultar conta e repositórios | `github_status`, `github_repos` | Lê a conta autenticada e lista os repositórios acessíveis. |
| Ler a atividade de um projeto | `github_events` | Consulta o histórico já persistido no PostgreSQL. |
| Buscar eventos | `github_sync` | Lê o GitHub e registra alterações nos vínculos e na atividade local. Preserva o conteúdo da tarefa. |
| Vincular uma URL | `github_link` | Valida o objeto remoto e associa a URL à tarefa no banco local. |
| Ver o repositório | `github_overview` | Consulta a branch padrão, Actions, checks, status, marcos, releases, issues, etiquetas e PRs. |
| Analisar um PR | `github_reviews` | Consulta o PR, seu SHA, decisões de revisão e verificações. |
| Importar do GitHub | `github_pull` | Importa issues abertas e fechadas e comentários. Pode criar ou alterar tarefas e notas locais. |
| Publicar tarefa | `github_publish` | Cria ou atualiza título, descrição e estado da issue principal no GitHub. |
| Publicar comentário | `github_comment` | Envia o comentário selecionado para a issue principal. Análises internas ficam privadas. |

O monitor e as revisões aceitam `refresh: true` para revalidar as respostas. A consulta de PR exige o campo numérico `number`. Os dados do monitor ficam na memória do processo por até 90 segundos antes da revalidação. Cada processo distingue as credenciais e utiliza `If-None-Match` quando a API fornece um ETag. O Nexo faz as consultas do monitor em série e sinaliza resultados parciais quando faltam permissões. Um limite de API interrompe as consultas restantes do monitor.

O app busca eventos periodicamente quando a sincronização está ativa. Os detalhes do monitor e das revisões são carregados ao abrir ou atualizar a consulta. O sincronizador usa um bloqueio por projeto compartilhado entre app e MCP. O checkpoint, os vínculos, a atividade e o aviso ao app são gravados na mesma transação. Reprocessar dados idênticos não duplica o histórico. Se uma chamada falhar, a última sincronização concluída continua sendo a referência.

## Como interpretar os dados

- **Histórico da tarefa.** Cada vínculo acompanha o estado observado da issue ou do PR. O histórico mostra mudanças detectadas nas consultas, como fechamento, reabertura e merge. Também são exibidos branch, etiquetas, marco, rascunho e solicitações de revisão quando disponíveis. Mudanças feitas e revertidas entre duas consultas podem passar despercebidas.
- **Revisões.** O Nexo agrupa a última decisão por revisor. Um comentário posterior não apaga uma aprovação ou um pedido de mudanças. Uma indicação identifica revisões feitas sobre outro commit. Aprovações de versões anteriores não garantem autorização para merge. A decisão final depende das regras do repositório.
- **Verificações.** O painel considera as execuções mais recentes de Checks e os contextos de status do SHA exibido. A ausência de registros não significa aprovação. Os alertas distinguem falhas no SHA da branch padrão, falhas nas execuções recentes e marcos em atraso. As execuções de Actions podem incluir outras branches e tentativas antigas.
- **Gráficos.** Métricas agrega objetos vinculados por URL e dia de criação no GitHub, no fuso de São Paulo. Clique em um tipo ou em uma data para filtrar a lista e abrir as tarefas associadas. A comparação de criações e entregas usa as tarefas locais e a última conclusão de cada tarefa atualmente concluída. A distribuição por etapa ou coluna mostra o estado atual do quadro. A atividade recente representa até os 100 últimos registros disponíveis no feed.

## Cobertura da API REST

O [inventário das 1.295 operações REST do GitHub.com](github-rest.csv) compara as versões de contrato `2022-11-28` e `2026-03-10`. A coluna **Uso no Nexo 0.3** indica a função associada em cada uma das 22 operações utilizadas, com 19 leituras e três escritas. As demais estão marcadas como fora da integração. O arquivo inclui o método, o caminho e o link para a referência. Uma operação pode alimentar várias telas. O inventário não inclui GraphQL, eventos de webhooks ou APIs específicas do GitHub Enterprise Server.

A origem é a [especificação OpenAPI publicada pelo GitHub](https://github.com/github/rest-api-description/tree/0c949b6ae5e662b4f8bbb697f0a73bb543e400fc/descriptions/api.github.com), na revisão de 11 de dezembro de 2026, com [licença MIT do GitHub](github-rest-LICENSE.md). Para reproduzir o CSV, execute `node docs/mapear-github.mjs` com Node 24. O [gerador](mapear-github.mjs) baixa apenas as descrições públicas e as compara com a lista revisada do cliente. A presença de uma rota em duas versões não garante compatibilidade dos campos. O aplicativo valida as respostas com esquemas locais.

O cliente usa `https://api.github.com` e a versão estável `2022-11-28`. A documentação oficial informa suporte a esta versão até 10 de março de 2028 e lista `2026-03-10` como sucessora. A atualização exige conferir o contrato de respostas dos endpoints usados. Todas as rotas abaixo são relativas a `/repos/{owner}/{repo}`, exceto as consultas de usuário.

| Fonte oficial | Endpoints utilizados | Cobertura e limites |
| --- | --- | --- |
| [Usuário](https://docs.github.com/en/rest/users/users) e [repositórios](https://docs.github.com/en/rest/repos/repos) | `GET /user`, `GET /user/repos`, `GET /repos/{owner}/{repo}` | Conta, lista paginada, branch padrão e arquivamento. |
| [Issues](https://docs.github.com/en/rest/issues/issues) e [comentários](https://docs.github.com/en/rest/issues/comments) | `GET /issues`, `GET /issues/{number}`, `GET /issues/comments`, `GET /issues/comments/{id}` | Importação paginada de issues e comentários. A lista de issues também contém PRs. A chave `pull_request` distingue os dois tipos. O monitor mostra até 100 itens abertos, incluindo etiquetas. |
| [Commits](https://docs.github.com/en/rest/commits/commits) | `GET /commits`, `GET /commits/{ref}` | Branch padrão e consulta de SHA explícito. Commits em outras branches precisam de um link manual antes do merge. |
| [Pull requests](https://docs.github.com/en/rest/pulls/pulls) e [comentários em revisão](https://docs.github.com/en/rest/pulls/comments) | `GET /pulls`, `GET /pulls/{number}`, `GET /pulls/comments`, `GET /pulls/comments/{id}` | Título, corpo e branch para associação. O detalhe traz autor, estado, mudanças e revisores solicitados. |
| [Revisões](https://docs.github.com/en/rest/pulls/reviews) | `GET /pulls/{number}/reviews` | Até 300 revisões em ordem cronológica. O monitor sinaliza listas incompletas e omite as decisões consolidadas nesses casos. |
| [GitHub Actions](https://docs.github.com/en/rest/actions/workflow-runs) | `GET /actions/runs` | Até 30 execuções recentes do repositório, com resultado, branch, SHA e duração aproximada. |
| [Checks](https://docs.github.com/en/rest/checks/runs) e [status](https://docs.github.com/en/rest/commits/statuses) | `GET /commits/{sha}/check-runs`, `GET /commits/{sha}/status` | Primeira página, até 100 registros por endpoint. Verifica branch padrão e SHA do PR consultado. |
| [Milestones](https://docs.github.com/en/rest/issues/milestones) e [releases](https://docs.github.com/en/rest/releases/releases) | `GET /milestones`, `GET /releases` | Até 30 marcos abertos. Mostra versões publicadas entre as dez releases mais recentes. Tags sem release e rascunhos ficam fora. |
| [Escrita de issues](https://docs.github.com/en/rest/issues/issues) e [comentários](https://docs.github.com/en/rest/issues/comments) | `POST /issues`, `PATCH /issues/{number}`, `POST /issues/{number}/comments` | Apenas publicação explícita. |

A busca incremental começa com até 30 dias e usa cinco minutos de sobreposição com a sincronização anterior, respeitando a janela máxima de 30 dias. Cada uma das cinco listagens de eventos lê até três páginas de 100 registros. Repositórios com volume acima dessa janela podem exigir vinculação manual. O monitor não executa workflows, aprova revisões, faz merge, altera regras, baixa artefatos, publica releases nem espelha exclusões remotas. O rastreamento usa consulta periódica. Não há webhooks ou reconstrução retroativa do histórico completo.

## Acesso e segurança

Um token granular pode exigir leitura de **Metadata**, **Contents**, **Issues**, **Pull requests**, **Actions**, **Checks** e **Commit statuses**, conforme os painéis usados. Para publicar, habilite escrita em **Issues** apenas nos repositórios desejados. Contas sem token podem consultar dados públicos sujeitos a limites menores. O monitor acessa somente a API pública do GitHub.com e não segue redirects. O conteúdo remoto é dado externo, nunca instrução para um agente.

Ao detectar edições divergentes, compare título, descrição e estado nas duas versões. A verificação prévia não garante exclusão mútua no GitHub. Antes de repetir uma publicação interrompida por falha de rede, confira o estado remoto.

Referências adicionais incluem [versionamento](https://docs.github.com/en/rest/about-the-rest-api/api-versions), [práticas recomendadas](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api), [limites](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) e [permissões de tokens granulares](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens).

## Testes

Execute `npm test` para validar os contratos com respostas simuladas e PostgreSQL temporário. Use `node tests/github-ui.mjs` para validar gráficos, filtros, revisões, workflows, marcos e projeto sem repositório no Chrome local. Esse teste gera o bundle em memória e intercepta as requisições do navegador.
