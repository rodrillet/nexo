# Nexo 0.16.0 · Guia de recursos

O quadro abre no último projeto escolhido no Mac. Para começar um projeto, escolha uma sigla curta e cadastre os agentes pelo nome. Para que um agente retome o trabalho em outra sessão, peça que ele atualize o checklist e registre as decisões e o próximo passo na própria tarefa.

[Instalação](../README.md#instalar-no-macos) · [Fluxo MCP](ARQUITETURA.md#ciclo-de-trabalho-por-mcp) · [GitHub](GITHUB.md) · [Outro computador ou VPS](VPS.md)

## Novidades das versões 0.6.0 a 0.16.0

O [README](../README.md) lista o que entrou em cada versão: regras do projeto, faixa **Precisa de você**, links `nexo://`, linha de comando, faixa **Agentes agora**, hooks do Claude Code e do Codex, tokens e custo por tarefa, instalação em todos os agentes o redesign em grafite neutro, a identificação de agente e origem, as métricas auditadas, os tokens durante a conversa, as tarefas paradas, a coluna de atrasadas, as verificações do PR no cartão, a paleta de comandos, a caixa de entrada entre projetos, as visões salvas e o detalhe da tarefa em três modos. O servidor MCP registra 56 ferramentas no perfil pessoal e 29 para agentes convidados; a [tabela do README](../README.md#ferramentas-mcp) mostra quais.

## Novidades da versão 0.5.1

Abra **Agentes MCP** e selecione **Antigravity CLI** para copiar o comando do Terminal ou **Antigravity IDE** para obter o JSON do editor. Em **Orquestração**, crie um agente ou selecione quem já trabalha com esse provedor. Verifique a política do projeto em **Permissões dos agentes**. Confira o [guia de conexão](../README.md#conectar-agentes).

## Recursos da versão 0.5.0

Em **Plano de trabalho**, digite um pedido e escolha o destinatário. Convites de edição com o mesmo nome têm identificadores diferentes. O portal permite resolver apenas o pedido dirigido ao próprio convite. O proprietário pode cancelar ou redirecionar o pedido pelo cartão. O sino no Mac reúne pedidos gerais e pessoais em projetos ativos. Abrir um pedido de projeto oculto também o recoloca na barra lateral.

Retome um rascunho ao voltar ao formulário no Mac. Ative a pausa opcional do cronômetro em **Configurar etapas**. Abra as abas da tarefa para carregar as notas, as sessões e o histórico em páginas de 30 itens. Consulte as [medições do quadro](DESEMPENHO.md), o [webhook do GitHub](GITHUB.md#webhook-na-vps) e o [backup da VPS](BACKUP.md).

## Recursos da versão 0.4.0

- **Menu de contexto**. Clique com o botão direito ou use Shift + F10 no item focado. A lateral oferece ações específicas para cada projeto e agente. O quadro oferece ações do cartão, da etapa ou da área livre. Navegue com as setas, confirme com Enter e saia com Esc.
- **Arquivar**. No menu do projeto, arquive para toda a equipe. O Nexo interrompe sessões e cronômetros e bloqueia alterações. Use **Ocultos e lixeira → Desarquivar** para voltar. Ocultar muda apenas a barra lateral deste Mac.
- **Transferir**. Abra uma tarefa atribuída e em andamento. Defina o agente de destino e o próximo passo. Se houver uma sessão ativa, copie o pedido para o agente atual. O destinatário recebe uma instrução de aceite. Em **Histórico → Transferências**, confira a origem, o destino, o resumo, as sessões e os modelos declarados. Veja o [guia de handoff](HANDOFF.md).
- **Espaço no Mac**. Vincule uma pasta Git e escolha a validade do inventário. Crie worktrees, reveja sugestões e confirme a limpeza de cada item na prévia. Veja o [guia de espaço](ESPACO.md).
- **Administração via MCP**. Abra **Opções do projeto → Permissões dos agentes**. A autorização de administração é local e vale para todos os clientes pessoais daquele projeto e perfil. A alteração tem efeito imediato. O agente pode preparar um convite. Em **Acessos**, escolha **Preencher**, revise e gere a credencial.
- **Instalação**. Configure o PostgreSQL nativo no Mac, use Docker ou instale em servidor próprio com SSH. Veja o [guia de instalação](INSTALACAO.md).

## Como operar o quadro

| Área | O que fazer |
| --- | --- |
| **Tarefas** | Clique no título de uma coluna para recolher seus cartões. As cores identificam as etapas. Arraste o cartão ou use o seletor de etapa no detalhe. Só a fila manual altera a ordem usada pelos agentes. |
| **Contagens** | Selecione Abertas, Atrasadas, Em andamento, Em revisão ou Concluídas. As contagens abrangem o projeto inteiro. Atrasadas, Em andamento e Em revisão também entram em Abertas. O botão ao lado dos filtros mostra quantas tarefas continuam visíveis. |
| **Progresso** | A porcentagem do projeto é a fração de cartões concluídos. No cartão, é a fração de itens marcados no checklist. Uma tarefa concluída vale 100%. Uma tarefa aberta sem checklist não tem estimativa. |
| **Nova tarefa** | Dê um título e salve ou avance por responsável, prazo e plano de trabalho. A etapa de origem vem do botão de inclusão da coluna. Use o plano para registrar dependências, pedidos de intervenção e o próximo passo. |
| **Detalhes** | Confira a criação, o responsável, a última atuação de um agente e as abas Discussão, Sessões, GitHub e Histórico. A sessão que criou o cartão pode ser diferente da primeira execução e da conexão atual. O ID de conversa depende do cliente. |
| **Minhas tarefas** | Use ⌘⇧F para abrir tarefas pendentes do seu nome de perfil e pedidos de intervenção no projeto. O filtro Precisa de mim isola os pedidos. Registre a resposta antes de marcar uma solicitação como resolvida. |
| **Projeto** | Edite os dados, bloqueie o trabalho e defina as etapas. Há quatro fases de fila e até 24 colunas. Cada etapa adicional pertence a uma fase. Ao remover uma coluna extra, seus cartões voltam à coluna base da fase. |
| **Badges** | Cadastre cores por nome. Pessoas e agentes aplicam os mesmos nomes às tarefas. No MCP, envie a lista desejada em `labels`. Remover a cor personalizada preserva as etiquetas já usadas. |
| **Agentes** | Cadastre um nome por agente. Codex, Claude, Gemini, Antigravity, Grokbot, Grok, Cursor e Copilot têm identificações próprias. Use Outro para os demais clientes MCP. Os filtros de nome e provedor se aplicam em conjunto. Uma seleção vazia libera aquele critério. |
| **Acessos** | Emita uma chave por pessoa ou agente. Leitores e editores usam o portal. Agentes usam o MCP limitado ao projeto. A chave é exibida uma vez e vale até a revogação ou o vencimento. Cada convite representa uma identidade, inclusive se duas pessoas têm o mesmo nome. |
| **Auditoria** | Filtre os últimos 250 registros por identidade. O histórico de trabalho fica separado dos convites, entradas no portal e escritas de convidados. Consultas rotineiras e recusas anteriores à autorização não têm cobertura completa. |
| **Ocultos e lixeira** | Ocultar afeta só este Mac. Mover para a lixeira afeta todos. Use ⌘⇧L para restaurar ou apagar de vez. Restauração de projeto pode reativar convites válidos. A exclusão local preserva os dados do GitHub. |
| **Atividade e métricas** | Localize uma ação por pessoa, data ou tipo. Compare criações e entregas, ciclo, prazos e a distribuição entre responsáveis e etapas. Em projetos vinculados, consulte a atividade do GitHub e os cartões relacionados. |
| **Memória** | Registre decisões, contexto e procedimentos que todo agente do projeto pode consultar. Cite outra nota com `[[nome-da-nota]]`. **Importar** traz as memórias do Claude Code deste Mac, com prévia; notas que parecem ter senha vêm desmarcadas. Use G N para abrir a página. |
| **Sistema** | Confira tempo ativo e conexão com os serviços. O sinal da VPS é renovado a cada 15 segundos e vence em 45 segundos. O som do Mac avisa sobre criação, mudança de etapa, atribuição a você no projeto aberto e pedidos de intervenção nos projetos ativos. |
| **Configurações** | Ajuste nome, foto, tema, densidade e conexão. Os dados de cada PostgreSQL continuam no servidor de origem. Trocar o perfil não copia os projetos entre bancos. |

## Vinte recursos adicionais implementados

| Nº | Recurso | Como usar |
| --- | --- | --- |
| 01 | Favoritos privados | No menu do cartão, escolha Favoritar tarefa. A marca fica no Mac e o filtro Favoritas reúne as marcadas. |
| 02 | Visão salva do projeto | Combine filtros, responsável e ordenação. Salve uma combinação por projeto no Mac e use Aplicar salvo para recuperá-la. |
| 03 | Duplicação com checklist zerado | Reaproveite título, descrição, prioridade, cor, etiquetas e plano. A cópia entra na fila com os passos desmarcados. |
| 04 | Exportação de resumo em Markdown | Copie chave, título, contexto e checklist pelo menu do cartão e cole no cliente de trabalho. |
| 05 | Chave curta para commits | Copie só o identificador, como `APP-08`, e inclua-o no commit ou PR para facilitar a associação. |
| 06 | Autoatribuição rápida | Assuma ou remova sua própria atribuição pelo menu, sem abrir o formulário. |
| 07 | Ordenação por esforço | Ordene por Tempo registrado para comparar intervalos já salvos e em curso. |
| 08 | Ordenação por progresso | Encontre os cartões com maior proporção de etapas prontas dentro da coluna. |
| 09 | Triagem de alterações recentes | Use Atualizadas para identificar rapidamente o último avanço de cada coluna. |
| 10 | Identificação de lacunas | Combine Sem etiquetas, Sem responsável e Sem prazo para encontrar cartões incompletos. |
| 11 | Agenda diária | Use Vence hoje em conjunto com Abertas para identificar entregas do dia. |
| 12 | Presença dos agentes | Selecione Sessão ativa para isolar as execuções com sinal recente. |
| 13 | Conferência de tempo em curso | Selecione Timer ativo para localizar cronômetros esquecidos, inclusive sem sessão ativa. |
| 14 | Reorganização da linha de produção | Renomeie e reordene colunas sem recriar tarefas. Recolha as etapas fora do foco. |
| 15 | Recuperação da posição | Ao restaurar uma tarefa, o servidor tenta reinseri-la na posição anterior dentro da etapa. |
| 16 | Proteção contra exclusão acidental | A interface exige digitar EXCLUIR para a remoção definitiva de um item da lixeira. |
| 17 | Prevenção de ciclos | Ao salvar uma dependência circular, a gravação é recusada. Uma tarefa ainda necessária para outra fica protegida na exclusão. |
| 18 | Convites temporários | Escolha uma validade. Revogue individualmente uma chave sem precisar trocar as demais. |
| 19 | Revisões associadas ao código analisado | Confira revisões realizadas sobre um SHA anterior no detalhe do PR antes de considerar o trabalho aprovado. |
| 20 | Recuperação do serviço remoto | Acompanhe a disponibilidade do Redis e o retorno do MCP após a reconexão. O instalador permite reaplicar o pacote preservando os volumes gerenciados. |

## Componentes e otimizações

| Área | Implementação | Próxima melhoria |
| --- | --- | --- |
| [Quadro e lista](../web/board.tsx) | Cartões neutros, largura adaptada por coluna, menus por clique direito e teclado, contagens e índices locais de notas e eventos. | Virtualizar quadros extensos e adicionar operações em lote com prévia. |
| [Formulários](../web/task-flow.tsx) e [controles](../web/controls.tsx) | Etapas guiadas, seletores, calendário, validação e rascunhos locais recuperáveis. [Ícones próprios](../web/icons.tsx) e [dicas de uso](../web/hints.tsx). | Modelos de tarefa por projeto. |
| [Administração](../web/management.tsx) e [portal](../web/guest.tsx) | Etapas, permissões, convites, intervenção por identidade, auditoria, alertas, lixeira e painel de serviços. | Contas com SSO, exportação e retenção configurável da auditoria. |
| [PostgreSQL](../server/schema.ts) | Posições únicas por coluna, paginação por cursor, índices de sessões abertas, atividades, dependências e eventos. Transações por projeto e verificação de versão para edições concorrentes. | Separar a conta de migração da conta de uso. |
| [Atualização](../server/server.ts) | LISTEN/NOTIFY, eventos HTTP e avisos entre projetos e agrupamento de avisos próximos. O portal consulta o estado a cada dez segundos. | Aplicar diferenças por tarefa. Hoje a gravação depende do banco online. |
| [GitHub](GITHUB.md) | Webhook assinado, busca incremental, eliminação de duplicatas, cache com ETag, histórico de estados e monitor de verificações. | Ampliar a paginação para repositórios de alto volume. Consulte a cobertura da API antes de planejar automações. |
| [VPS](VPS.md) | SSH, Docker Compose, PostgreSQL, Redis, MCP remoto, portal, Caddy opcional e diagnóstico por sinal periódico. [Backups verificados](BACKUP.md). | Alertas fora do Mac e histórico de disponibilidade por período. |
| [Aplicativo macOS](../macos/RELEASE.md) | WebKit, fontes e Node locais. O menu do Mac mantém o acesso após ⌘W. ZIP com verificação SHA-256. | Assinatura Developer ID, notarização e distribuição universal para Intel e Apple Silicon. |

A seção de melhorias descreve trabalho futuro. A instalação na VPS pressupõe uma máquina Linux e acesso SSH. A rede privada, o DNS e o domínio público são administrados pelo responsável pela instalação. O Nexo organiza o trabalho registrado. A execução de cada modelo continua no cliente de IA escolhido.
