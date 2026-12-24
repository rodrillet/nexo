![Nexo para macOS — projetos, tarefas e agentes](docs/capa.svg)

# Nexo

**Um Kanban para pessoas e agentes que trabalham no mesmo projeto.** Defina a ordem das tarefas no Mac, acompanhe as mudanças ao vivo e retome o trabalho em outra sessão. O PostgreSQL guarda o que foi decidido, quem está trabalhando e qual é o próximo passo.

[**Baixar v0.16.0 para Apple Silicon**](https://github.com/rodrillet/nexo/releases/tag/v0.16.0) · [Instalação](#instalar-no-macos) · [Agentes MCP](#conectar-agentes) · [GitHub](#github) · [Acessos](#compartilhar-um-projeto) · [Guia de recursos](docs/RECURSOS.md)

![Quadro do Nexo com cartões em ordem de trabalho, etapas e responsáveis](docs/board.png)

## O que acontece quando a sessão termina?

Imagine que Vega, no Codex, começou a corrigir `APP-08`. Já reproduziu o erro e escreveu um teste. Antes de sair, marca as etapas concluídas e transfere o cartão para Lua, no Claude Code, com um resumo.

> O teste reproduz a duplicação ao importar a mesma issue duas vezes. Falta corrigir a busca pelo número da issue, repetir a importação e conferir o histórico.

Ao abrir a sessão no Claude, Lua consulta `get_brief`, aceita a transferência e retoma `APP-08`. O histórico registra quem iniciou, entregou, aceitou e devolveu a tarefa, com sessão e modelo quando disponíveis. A reserva no PostgreSQL impede que duas sessões assumam o mesmo cartão ao mesmo tempo. Veja o [exemplo de handoff entre agentes](docs/HANDOFF.md).

O Nexo compartilha o que as pessoas e os agentes registram no projeto. As conversas privadas permanecem nos clientes. Para preservar o contexto ao longo do trabalho, salve cada avanço relevante.

| No aplicativo | O que você pode fazer |
| --- | --- |
| **Tarefas** | Arrastar cartões, personalizar até 24 colunas e definir responsáveis, prazos, etiquetas, dependências e bloqueios. |
| **Detalhes do cartão** | Marcar etapas, acompanhar o cronômetro, solicitar intervenção e consultar comentários, análises, sessões e versões anteriores do próximo passo. |
| **Atividade** | Buscar ações por dia, conferir quem alterou uma tarefa e voltar ao cartão pelo histórico. |
| **Métricas** | Comparar criações e entregas em 7, 14 ou 30 dias, ver atrasos, ciclo médio, distribuição por responsável e eventos do GitHub. |
| **Sistema** | Acompanhar a conexão com o banco e os serviços e configurar avisos sonoros de novas tarefas, mudanças de etapa e pedidos de intervenção. |
| **Espaço no Mac** | Criar worktrees, medir caches, proteger itens e conferir sugestões de limpeza dos agentes antes de liberar espaço. |

<details>
<summary>Ver a tarefa, o histórico e os gráficos do projeto de exemplo</summary>

![Detalhes de uma tarefa, com progresso e contexto registrado](docs/task.png)

![Exemplo de transferência, aceite e devolução entre agentes com histórico por modelo](docs/audit-transfers.png)

![Menu de contexto de um projeto na barra lateral](docs/side-menu.png)

![Atividade recente do projeto agrupada por dia](docs/activity.png)

![Métricas de entregas, distribuição das tarefas e atividade no GitHub](docs/metrics.png)

</details>

## Novidades da versão 0.16.0

- **Memória do projeto**: decisões, contexto e procedimentos ficam num lugar que todo agente consulta pelo MCP, com busca, ligações `[[nome-da-nota]]` e versões anteriores.
- **Índice no início da conversa**: `get_brief`, `get_context` e o hook levam só nome e resumo das notas; o texto é lido sob demanda.
- **Página Memória (G N)** para buscar, escrever, editar, restaurar uma versão e apagar.
- **Importar do Claude Code**: traz as notas guardadas neste Mac, com prévia. As que parecem ter senha vêm desmarcadas.
- **Quatro ferramentas novas**: `search_memories`, `read_memory`, `write_memory` e `delete_memory`.

### Versão 0.15.1

- **Link `nexo://` com o app oculto** traz a janela para a frente no macOS 14 ou posterior.
- **Detalhe editado no lugar**: título, descrição e etiquetas, além de etapa, responsável, prioridade e prazo.
- **Caixa de entrada em lote**: selecione itens do mesmo tipo para resolver pedidos (com confirmação), adiar ou dispensar. O sino antigo sai do cabeçalho.
- **Cartão mostra "Aguardando você"** sempre que há pedido aberto, mesmo sem sessão viva.
- **Quadro**: recolher fica guardado em qualquer agrupamento, a coluna Atrasadas aparece em todos, a barra cabe numa linha com filtro e a janela pequena mostra mais cartões.
- **Teclado e paleta**: D e L abrem prazo e etiqueta do cartão em foco; a paleta vale para o cartão em foco e ganha "Abrir PR".
- **Avisos dentro do diálogo aberto**, incluindo o desfazer, e esqueleto da janela na abertura lenta.

### Versão 0.15.0

- **Superfícies em camadas e cabeçalho de uma linha**: escada de cinza por profundidade, painel de conteúdo recuado, contraste alto opcional e o primeiro cartão mais perto do topo.
- **Opções de exibição**: agrupe o quadro por etapa, responsável, prioridade, origem ou situação do agente, escolha o que aparece no cartão e filtre as concluídas.
- **Paleta de comandos no ⌘K** com navegação, criação e ações na tarefa aberta, e **teclado nos cartões** (J/K, A, P, E, X, criação rápida na coluna).
- **Desfazer por 5 segundos** no aviso ou com ⌘Z.
- **Cartão com estado do agente**, trilha de etapas e prova de verificação.
- **Detalhe da tarefa em três modos** (painel, diálogo ou página inteira), com etapa, responsável, prioridade e prazo editados no lugar.
- **Caixa de entrada entre projetos**: pedidos, transferências, tarefas paradas, revisões, prazos vencidos e verificações falhando num lugar, com adiar.
- **Visões salvas e favoritos** na barra lateral, com link `nexo://view/...`.
- **Acabamento**: esqueletos de carregamento, estados vazios com ação, menus translúcidos e barra de seleção em lote no pé do quadro.
- **Linha de comando**: `nexo link` põe o commit atual no rastro da tarefa. O portal de convidados acompanha o tema do sistema.

### Versão 0.14.0

- **Tokens durante a conversa**: o consumo entra no cartão enquanto o agente trabalha, sem esperar o fim da sessão, e também vale para sessões sem ID do cliente.
- **Nexo cobra o que ficou parado**: `get_brief` lista as pendências do agente e as tarefas paradas, o quadro ganha a faixa de tarefas paradas e `claim_next` explica por que entregou aquela tarefa. `create_task`, `update_task` e `handoff_task` respondem de forma compacta por padrão no MCP.
- **Rastro do GitHub no cartão**: a aba GitHub mostra a linha do tempo de issue, commits e PR, com o agente que estava na tarefa em cada passo.
- **Verificações do PR**: o cartão mostra se as verificações do PR passaram, falharam ou estão em andamento. Sem verificações no repositório, indica quando o PR registra os testes feitos.
- **Coluna Atrasadas**: tarefas com prazo vencido aparecem numa coluna derivada, sem sair da etapa real.
- **Ícone por projeto** e opção **Sempre perguntar sobre o projeto** nas configurações, para repositórios ainda sem projeto.
- **Faixa de agentes enxuta**: mostra quem tem trabalho e agrupa os ociosos em um resumo.
- **Portal de convidados no tema novo**, com os mesmos tokens do app.

### Versão 0.13.0

- **Agente e origem de cada sessão**: o Nexo reconhece Cursor, ChatGPT, Claude Desktop e Antigravity pelo nome do cliente MCP. Quando falta provedor, modelo ou origem, `get_brief`, `claim_next` e `accept_handoff` devolvem `identify`, e o agente responde com `identify_session`. O cartão e o detalhe mostram o percurso da tarefa.
- **Ciclo que bate com o trabalho**: o ciclo soma o tempo em andamento e em revisão. Retomadas e reaberturas contam todo o trabalho e nada do intervalo parado.
- **Só execuções reais**: horas e contagens por agente ignoram as sessões sem duração de quem só criou ou comentou.
- **Métricas novas**: tempo médio por etapa, retrabalho e execuções por agente, origem e modelo, com a cobertura de tokens e custo.
- **Cronômetro ao assumir**: mover o cartão para andamento pelo MCP inicia o cronômetro, como `claim_next`.

### Versão 0.12.0

- **Redesign em grafite neutro**: pretos e cinzas sem matiz, borda de 1 px entre superfícies e cor só onde informa estado. As colunas do kanban perdem o fundo colorido; a cor da etapa fica no ícone.
- **Cartão mais útil**: etapas no formato 2/5, estado do pull request vinculado, origem da sessão ao lado do agente (Orca, Terminal, Claude Desktop) e prazo, com ícones do mesmo conjunto.
- **Transição entre etapas**: o cartão desliza até a nova coluna quando muda de etapa. Com "reduzir movimento" ativo, ele apenas esmaece.
- **Tokens em um arquivo**: `web/tokens.css` concentra cor, raio, espaço e movimento, com contraste mínimo de 4,5:1 nos dois temas.

### Versão 0.11.0

- **ID da conversa pelo hook**: o hook de início informa o ID atual ao servidor MCP, então a sessão certa é liberada e recebe o uso mesmo no Codex e depois de `/clear` ou `/resume`. Ele também avisa quando o servidor da conversa é mais antigo que o app.
- **Prompts MCP**: `brief` e `handoff` viram comandos no cliente, como `/mcp__nexo__brief` no Claude Code.
- **Cartão como recurso**: `nexo://task/NEX-12` devolve o cartão em JSON para clientes que leem recursos MCP.

Depois de atualizar, reconecte o servidor em `/mcp` ou abra nova conversa nos agentes que já estavam abertos.

### Versão 0.10.0

- **Tokens e custo**: no fim da conversa do Claude Code, o Nexo soma os tokens por modelo e mostra o total e o custo estimado no cartão e em Métricas, por tarefa, provedor e modelo.
- **Hooks do Codex**: contexto do projeto no início da sessão e liberação no fim, como no Claude Code. Aprove os hooks no Codex com `/hooks`.
- **Claude Desktop e Antigravity IDE**: o instalador de agentes registra o Nexo nos dois sem copiar JSON, e `mcp.cjs uninstall` desfaz a instalação em todos os clientes.
- **Convites**: agente convidado volta a ler o brief em projeto com provedores restritos.

### Versão 0.9.0

- **Agentes agora**: faixa abaixo do quadro com os agentes do projeto, a tarefa de cada um e se a sessão está ativa, ausente ou parada.
- **Hooks do Claude Code**: o instalador grava hooks que dão o contexto do projeto no início da conversa e liberam a sessão no fim, preservando os hooks que já existem.
- **`nexo open`**: `nexo open NEX-12` abre o cartão no app pela linha de comando.
- **Codex**: o instalador libera no `config.toml` as variáveis de sessão e ambiente, e o Nexo passa a reconhecer o ambiente do agente também no Codex.

### Versão 0.8.0

- **Regras do projeto**: lista curta de regras que todo agente recebe no brief; o botão **Regras** no quadro mostra, adiciona e remove.
- **Precisa de você**: faixa no topo do quadro com os pedidos de intervenção, para responder e resolver sem abrir a tarefa, e contador na barra lateral.
- **Links `nexo://`**: `nexo://task/NEX-12` abre o cartão e `nexo://project/NEX` abre o quadro; clicar numa notificação abre o cartão.
- **Linha de comando**: `brief`, `note` e `release` para hooks, statusline e automações.
- **Sessões**: o Nexo reconhece a conversa do Claude Code e mostra o ambiente do agente (Orca, T3 Code, Claude Desktop ou Terminal).
- **Agentes despachados**: a instrução instalada diz que, sob um orquestrador, vale a regra do coordenador.

### Versão 0.7.0

- **Instalar em todos os agentes**: um comando registra o MCP nos clientes do Mac e grava a instrução de uso do Nexo.
- **Agentes**: a barra lateral mostra o que cada agente está fazendo, e o assistente explica o fluxo de trabalho.
- **Interface**: tema escuro refinado, cartões, ícones, animações e layout para janelas estreitas.

### Versão 0.6.0

Conclusão só com etapas verificadas (`stepOps`), métricas rastreáveis (mediana do ciclo, tempo em revisão, horas por agente), fila de agentes explicável, PR do GitHub movendo a tarefa, filtro de texto (**/**) e acessibilidade.

### Versão 0.5.1

O **Google Antigravity** tem opções próprias para [Terminal e editor](#conectar-agentes). Cadastre agentes pelo nome e selecione **Antigravity** como provedor. O ícone acompanha o cartão e o histórico. As permissões do Antigravity e do Gemini são independentes.

### Recursos da versão 0.5.0

- Em **Solicitar intervenção**, escolha um editor ou um perfil do Mac. O sino reúne os pedidos gerais e os destinados ao perfil em todos os projetos ativos. O menu do macOS mostra a contagem mesmo com a janela fechada.
- Ao voltar a **Nova tarefa** ou **Editar**, restaure ou descarte o rascunho. Cada conexão guarda no Mac um rascunho de criação por projeto e um de edição por tarefa. Se outra pessoa já atualizou o cartão, copie o texto para comparar as mudanças.
- Em **Configurar etapas**, ative **Pausar cronômetro em revisão** para guardar o tempo ao entrar nessa fase. A regra manual continua sendo o padrão.
- O quadro carrega contagens e sessões ativas. Discussão, sessões e histórico abrem em páginas de 30 registros. O [teste reproduzível com 5.000 tarefas](docs/DESEMPENHO.md) mediu 59,1% menos bytes no resumo.
- Na VPS, configure o [webhook assinado do GitHub](docs/GITHUB.md#webhook-na-vps) e o [backup com restauração verificada](docs/BACKUP.md). São opções independentes. Consulte em **Sistema** a data da última cópia validada.

## Instalar no macOS

O pacote para **Apple Silicon** requer **macOS 13.5 ou posterior**. O aplicativo inclui Node.js, as fontes Geist e Geist Mono da Vercel e os serviços locais. **Cada pessoa usa o próprio banco.** O pacote vem sem credenciais do desenvolvedor.

### Instalação rápida pelo Terminal

Com PostgreSQL 15 a 18 ou [Homebrew](https://brew.sh/pt-br/) no Mac, cole o bloco inteiro. Ele verifica o instalador da versão 0.16.0, baixa e confere o app, cria um banco isolado neste Mac e abre o Nexo. A opção `--install-postgres` permite instalar PostgreSQL 17 pelo Homebrew se necessário.

```bash
(
  set -eu
  cd "$(mktemp -d)"
  curl -q -fsSL --proto '=https' --proto-redir '=https' -o install.sh https://github.com/rodrillet/nexo/releases/download/v0.16.0/install.sh
  echo 'ce6a01396dd487ccf0abdafd5d8156fc586db8dd1c3c13483cbe45fe92bada3e  install.sh' | shasum -a 256 -c -
  bash install.sh local --install-postgres
)
```

Para uma **VPS por SSH**, substitua a última linha de comando por `bash install.sh ssh minha-vps`. Use um alias SSH já verificado e Docker Compose v2 no servidor. Em Ubuntu ou Debian com root, `bash install.sh ssh minha-vps --install-docker` permite preparar o Docker também. Para Docker no próprio Mac, use `bash install.sh local --docker`. Confira os [pré-requisitos e opções de instalação](docs/INSTALACAO.md).

### Instalação manual ou atualização

1. Baixe `Nexo-0.16.0-arm64.zip` e `Nexo-0.16.0-arm64.zip.sha256` na [página da versão 0.16.0](https://github.com/rodrillet/nexo/releases/tag/v0.16.0).
2. No Terminal, abra a pasta dos dois arquivos e execute `shasum -a 256 -c Nexo-0.16.0-arm64.zip.sha256`. Prossiga se o resultado for `OK`.
3. Se estiver atualizando, faça um [backup](#dados-e-backup), salve o trabalho dos agentes e encerre o Nexo com **⌘Q**. Descompacte o ZIP e arraste `Nexo.app` para **Aplicativos**.
4. Abra o Nexo e escolha uma conexão. As capturas desta página usam dados de exemplo. Uma instalação nova começa no assistente de conexão.

> [!NOTE]
> O ZIP desta versão tem assinatura local ad hoc e não possui notarização da Apple. A conferência SHA-256 verifica a integridade do arquivo. Se o Gatekeeper bloquear a abertura, solicite uma cópia assinada e notarizada ou [compile o aplicativo no Mac](#desenvolvimento). Veja o [guia de distribuição](macos/RELEASE.md).

### Escolher o PostgreSQL

| Opção no assistente | Quando escolher | O que preparar |
| --- | --- | --- |
| **Neste Mac → Nativo** | Criar um banco local na porta 55437 | PostgreSQL 15 a 18 ou Homebrew para instalar o PostgreSQL 17. |
| **Neste Mac → Docker** | Isolar o banco em um contêiner na porta 55438 | Docker Desktop ou Colima em execução, com o comando `docker` disponível. |
| **Túnel SSH** | Usar um banco já instalado em outro computador | Acesso SSH por chave, porta do banco no servidor e credenciais do PostgreSQL. |
| **PostgreSQL ou VPN** | Usar um banco acessível por IP ou domínio | Rota de rede, VPN já configurada se necessária e credenciais. Mantenha a verificação TLS ativa. |
| **Nova VPS** | Atender convidados e agentes mesmo com o Mac desligado | Servidor Linux com SSH e Docker Compose v2. A instalação inclui PostgreSQL, Redis, MCP e portal. Consulte o [guia da VPS](docs/VPS.md). |

Para um banco existente, use **PostgreSQL 13 ou posterior** e uma conta dedicada com permissão para conectar, criar objetos no esquema e atualizar as tabelas do Nexo. **Testar** já prepara as tabelas e aplica migrações. Para SSH, valide a identidade do servidor e teste `ssh -o BatchMode=yes minha-vps true` com seu próprio alias antes de conectar.

Em **Configurações → Conexão**, você pode trocar de perfil. Cada banco conserva seus próprios dados. Reinicie os clientes MCP stdio após a troca.

<details>
<summary>Configurar o banco pelo Terminal se o app já estiver instalado</summary>

Execute no Mac apenas a opção desejada. Ajuste o caminho se instalou o Nexo em `~/Applications`.

**PostgreSQL nativo** em `127.0.0.1:55437`, com credenciais próprias e ativação automática pelo perfil do app ou do MCP.

```bash
bash /Applications/Nexo.app/Contents/Resources/public/install-db.sh --native --install-postgres
```

**PostgreSQL local** com Docker em execução.

```bash
bash /Applications/Nexo.app/Contents/Resources/public/install-db.sh --local
```

O instalador cria `nexo-postgres` com PostgreSQL 17, volume `nexo-pgdata`, banco `nexo`, conta `nexo_app` e porta `127.0.0.1:55438`. Para instalar apenas o banco em um host Docker remoto, substitua `--local` pelo alias SSH. O script preserva um `config.env` existente e interrompe a instalação nesse caso.

**VPS com servidor MCP e portal**, em modo privado, usando um alias SSH de exemplo.

```bash
bash /Applications/Nexo.app/Contents/Resources/public/install-vps.sh minha-vps
```

A instalação na VPS usa as portas de loopback `55439` para o PostgreSQL e `47832` para o serviço HTTP. O Redis fica na rede interna do Docker. Antes de instalar ou atualizar, confira os [requisitos, opções de domínio e instruções de backup](docs/VPS.md). Ao terminar pelo Terminal, encerre e reabra o Nexo.

</details>

### Montar a primeira fila

1. Abra **Novo projeto** com **⌘⇧N**. Escolha uma sigla única de 2 a 8 letras ou dígitos, como `APP`. Registre o objetivo e, se quiser, vincule `organização/repositório`.
2. Crie uma tarefa com **⌘N**. Descreva o resultado esperado, marque as etapas e indique as tarefas que precisam terminar primeiro. Salve com **⌘Enter**.
3. Em **Ordenar → Fila manual**, arraste os cartões na ordem em que os agentes devem trabalhar. Ordenar por prioridade, prazo ou criação altera a visualização. A fila manual continua definindo a ordem de execução.
4. Em **Opções do projeto → Configurar etapas**, ajuste as colunas. Cada coluna corresponde a uma das quatro fases internas, `todo`, `doing`, `review` ou `done`. Tarefas bloqueadas, com intervenção pendente ou dependências incompletas ficam fora da seleção automática.

Clique com o botão direito em um projeto na barra lateral. **Ocultar neste Mac** muda apenas a lista local. **Arquivar projeto** encerra sessões, pausa cronômetros e impede alterações para todos que usam o mesmo banco até o projeto ser desarquivado.

### Worktrees e caches

Abra **Espaço no Mac** na barra lateral e escolha o repositório local do projeto. Confira os tamanhos, ajuste o tempo de cache do inventário, crie worktrees e proteja os itens que quer manter. Os agentes podem sugerir uma limpeza pelo MCP pessoal. Revise a sugestão no app antes de confirmar. A remoção conserva a branch da worktree e envia caches para a Lixeira do Mac. Consulte os [critérios de limpeza e proteções](docs/ESPACO.md).

## Conectar agentes

### Instalar em todos os agentes de uma vez

Em **Agentes MCP** (**⌘⇧M**), clique em **Instalar**, ou rode no Terminal:

```bash
~/Applications/Nexo.app/Contents/MacOS/node ~/Applications/Nexo.app/Contents/Resources/mcp.cjs install
```

O comando encontra Claude Code, Codex, Antigravity CLI, Gemini CLI, Cursor, Claude Desktop e Antigravity IDE neste Mac, registra o servidor `nexo` em cada um, grava os hooks do [Claude Code](#hooks-do-claude-code) e do [Codex](#hooks-do-codex) e grava um bloco gerenciado `<!-- nexo:agents -->` em `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` e `~/.gemini/GEMINI.md` para que os agentes usem sempre o Nexo para gerir tarefas. Rodar de novo não duplica nada; o restante desses arquivos é preservado. Ajuste o caminho se o app estiver em `/Applications`. No Codex, a entrada `nexo` do `config.toml` recebe `env_vars` com as variáveis de sessão e ambiente (`ORCA_AGENT_SESSION_ID`, `T3CODE_THREAD_ID` e outras), porque o Codex só repassa ao servidor MCP as variáveis listadas ali.

No Claude Desktop a entrada vai para `~/Library/Application Support/Claude/claude_desktop_config.json`; feche e abra o app para ele ler o arquivo. No Antigravity IDE ela vai para `~/.gemini/config/mcp_config.json`, o mesmo arquivo do Antigravity CLI; atualize os servidores MCP no editor. Nos dois, só a entrada `nexo` de `mcpServers` muda: o resto do arquivo, a indentação e campos como `disabled` ficam como estão, e um arquivo que não é JSON válido não é alterado.

Para desfazer, troque `install` por `uninstall`. O comando tira o servidor `nexo`, os hooks e o bloco de instrução de cada cliente e preserva o que não é do Nexo.


### Conectar um cliente específico

Abra **Agentes MCP** com **⌘⇧M**. O assistente oferece comandos para Codex, Claude Code e Antigravity CLI, JSON para Antigravity IDE e outros clientes e uma opção HTTP. Em **Orquestração**, cadastre o agente, copie a instrução do projeto e abra uma nova sessão no cliente. Use um nome estável por agente e nomes diferentes para agentes que trabalham em paralelo.

| Transporte [MCP](https://modelcontextprotocol.io/) | Como conectar | Disponibilidade |
| --- | --- | --- |
| **stdio** | O cliente executa o Node.js e o `mcp.cjs` incluídos no aplicativo. | Cada cliente controla seu processo, mesmo com o Nexo encerrado. |
| **Streamable HTTP local** | Em **Servidor local**, copie URL e token separadamente. O padrão é `http://127.0.0.1:47831/mcp`. | Continua ativo na barra de menus com **⌘W**. Encerra com **⌘Q**. |
| **Streamable HTTP na VPS** | Use o endereço `/mcp` do servidor e um convite de agente limitado ao projeto. | Independe do Mac enquanto a VPS e os serviços estiverem disponíveis. |

> [!IMPORTANT]
> Reserve o stdio e o token pessoal do Mac para clientes de confiança. Eles permitem acesso amplo aos projetos e às ferramentas do GitHub. Para terceiros, [gere um convite por projeto](#compartilhar-um-projeto). Em HTTP, guarde a chave no campo Bearer do cliente. Mantenha segredos fora das instruções, dos logs e do repositório.

<details>
<summary>Comandos de configuração para Codex, Claude Code e Antigravity</summary>

Execute uma vez o comando do cliente escolhido. Os exemplos usam a pasta padrão do instalador rápido. Se o Nexo estiver em outra pasta, copie o comando diretamente do assistente para obter o caminho correto.

**Codex**

```bash
codex mcp add nexo -- "$HOME/Applications/Nexo.app/Contents/MacOS/node" "$HOME/Applications/Nexo.app/Contents/Resources/mcp.cjs"
```

**Claude Code**

```bash
claude mcp add --scope user nexo -- "$HOME/Applications/Nexo.app/Contents/MacOS/node" "$HOME/Applications/Nexo.app/Contents/Resources/mcp.cjs"
```

**Antigravity CLI**

```bash
agy mcp add --type stdio nexo -- "$HOME/Applications/Nexo.app/Contents/MacOS/node" "$HOME/Applications/Nexo.app/Contents/Resources/mcp.cjs"
agy mcp list
```

O comando cria ou atualiza a entrada `nexo`. Se já existir uma conexão com esse nome, confira antes o destino. Para desativar a integração no terminal, use `agy mcp disable nexo`.

**Antigravity IDE**

**Instalar em todos os agentes** já registra o Nexo no arquivo do editor. Para fazer à mão, em **Agentes MCP → Antigravity IDE → Conexão**, copie o JSON. Abra a configuração dos servidores MCP no editor. Se já existir a seção `mcpServers`, mescle apenas a entrada `nexo`. Salve e atualize os servidores. Se a entrada já estiver disponível por meio do CLI, use a conexão existente.

Em **Orquestração**, escolha um agente ou crie um com nome próprio. No MCP, use `provider: "Antigravity"` ao cadastrar o agente com `create_agent`. Informe o modelo separadamente quando conhecido.

Abra uma sessão e peça ao agente para listar os projetos do servidor `nexo`. A primeira ferramenta abre a conexão com o banco. Se mover o aplicativo, atualize o caminho no cliente.

</details>

### Retomar o trabalho em outra sessão

1. **Localizar.** Consulte `list_projects` e `list_agents`. Chame `get_brief` com `projectId` e `agent` para obter a próxima ação e um resumo curto. Inclua `taskId` para um cartão específico. Use `get_context` quando precisar da fila e da atividade.
2. **Assumir.** Use `accept_handoff` com tarefa, versão e nome para aceitar uma transferência específica. Para seguir a fila, `claim_next` prioriza a execução em andamento do agente, depois as transferências destinadas a ele e então as tarefas disponíveis. Se retornar `null`, não há trabalho elegível.
3. **Atualizar.** Leia `get_task` e envie a `version` mais recente em `update_task`. Ao alterar `steps`, envie o checklist inteiro. Salve decisões, evidências e o próximo passo em `handoff`. Para análises, use `add_note` com `kind` igual a `analysis`. Em conflito, releia e concilie as mudanças.
4. **Pedir ajuda.** Se faltar uma decisão, registre o motivo em `intervention`. Consulte `list_recipients` com `projectId` e envie o UUID em `interventionMemberId` para direcionar a solicitação. Use `null` para um pedido geral. A pessoa responsável resolve o pedido no aplicativo após registrar a decisão. Para consultar pedidos pendentes, use `list_tasks` com `needsIntervention` igual a `true`.
5. **Transferir.** Na sessão ativa, chame `handoff_task` com `taskId`, `version`, `agent`, `toAgent` e `handoff`. O cronômetro pausa e o responsável de destino precisa aceitar. Para devolver, use `handoffFrom` como destino.
6. **Encerrar.** Envie `review` ou `done` em `status` conforme o resultado. Para interromper e retomar depois, salve o contexto, pare o cronômetro se estiver contando tempo e use `release_session` na mesma conexão. Liberar a sessão por si só mantém o cronômetro em andamento.

No MCP, `create_task`, `update_task` e `handoff_task` respondem curto por padrão: identificador, versão, estado, título e próxima etapa (cerca de 90% menos texto que o cartão inteiro numa tarefa com handoff). Envie `compact: false` para receber o cartão. Em `claim_next` e `accept_handoff` o cartão inteiro é o padrão; envie `compact: true` quando já conhecer a tarefa. `get_brief` traz também `pending`, com o que o agente deixou aberto, e `stalled`, com as tarefas paradas do projeto. `claim_next` explica a escolha em `distribution`. Confira o ID recebido antes de agir, pois a fila pode mudar entre a consulta e a reserva.

<details>
<summary>Como identificar sessões, presença e transferências</summary>

Na aba **Sessões** do cartão, `processId` identifica a conexão MCP, `id` identifica a execução daquela tarefa e `externalId` guarda o identificador real da conversa quando disponível. Informe esse dado em `clientSessionId` ao usar `claim_next`, `create_task`, `update_task` ou `add_note`. No stdio, o Nexo também consulta `NEXO_CLIENT_SESSION_ID`, `CODEX_THREAD_ID` e `CLAUDE_CODE_SESSION_ID`; quando uma delas chega ao processo, omita `clientSessionId`. Se o cliente não fornecer o identificador, omita o campo. O ambiente da sessão (Orca, T3 Code, Claude Desktop ou Terminal) aparece ao lado do cliente.

Com os hooks instalados, o `SessionStart` também grava o ID atual da conversa para o servidor stdio aberto pelo mesmo cliente, em `conversations/<PID do servidor>` na pasta de dados do Nexo. O servidor lê esse arquivo a cada escrita, então o ID certo chega mesmo quando o cliente não repassa a variável (Codex) ou quando a conversa muda no mesmo processo (`/clear`, `/resume`). `NEXO_CLIENT_SESSION_ID`, quando definida, continua valendo acima disso.

Depois de atualizar o app, conversas que já estavam abertas seguem com o servidor MCP da versão anterior até reconectar em `/mcp` ou abrir nova conversa. Se esse servidor for anterior à 0.8.0, as sessões ficam sem ID e os hooks de fim de conversa não liberam nem gravam uso. O hook de início avisa quando encontra um servidor mais antigo que o app instalado.

O sinal de presença é renovado a cada 20 segundos. A reserva expira após 75 segundos sem sinal. Em HTTP, dois minutos sem requisições interrompem a renovação. A presença indica uma conexão recente. A tarefa e o histórico permanecem no banco depois que a conexão termina.

Use o identificador real em `model` quando disponível. Em stdio, `NEXO_MODEL` define o padrão do processo. Se mudar de modelo, informe o novo valor na próxima ação. Consulte o [guia de sessões e handoff](docs/HANDOFF.md).

Para transferir uma execução ainda ativa com autorização explícita, use o MCP pessoal. Consulte `list_sessions`, confira o `id` da execução e passe esse valor em `replaceSessionId` ao chamar `claim_next` com o mesmo agente. Convites não permitem substituir outra sessão.

</details>

### Ferramentas MCP

O [catálogo do servidor](server/actions.ts) registra **56 ferramentas** no MCP pessoal. Um agente com convite pode usar as **29** indicadas na coluna do meio, somente no projeto autorizado. Algumas operações administrativas exigem ativação no Mac.

| Finalidade | Agente convidado e MCP pessoal | Somente MCP pessoal |
| --- | --- | --- |
| Projetos | `list_projects` | `create_project`, `update_project` |
| Agentes e sessões | `list_agents`, `list_sessions`, `release_session` | `create_agent`, `identify_session`, `record_usage` |
| Contexto e fila | `get_brief`, `get_context`, `claim_next` | — |
| Regras do projeto | `add_rule`, `remove_rule` | — |
| Memória do projeto | `search_memories`, `read_memory`, `write_memory` | `delete_memory` |
| Transferências | `handoff_task`, `accept_handoff` | — |
| Espaço no Mac | — | `storage_inventory`, `storage_create`, `storage_suggest` |
| Sistema e acessos | `list_recipients` | `system_health`, `manage_access`, `manage_webhooks` |
| Tarefas | `list_tasks`, `search_tasks`, `list_blockers`, `list_labels`, `get_task`, `task_page`, `create_task`, `update_task` | — |
| Notas e métricas | `add_note`, `metrics` | — |
| Cronômetro | `start_timer`, `stop_timer` | — |
| Lixeira de tarefas | — | `list_trash`, `trash_task`, `restore_task`, `purge_task` |
| Lixeira de projetos | — | `trash_project`, `restore_project`, `purge_project` |
| Conta e repositórios | — | `github_status`, `github_repos` |
| Monitor e revisões | — | `github_overview`, `github_reviews` |
| Eventos e vínculos | `github_events`, `github_link` | `github_sync` |
| Importação | — | `github_pull` |
| Publicação externa | — | `github_publish`, `github_comment` |

As operações `purge_task` e `purge_project` apagam definitivamente um item já na lixeira. Exigem a versão atual e `confirm: true`. Use-as apenas após confirmação explícita.

### Prompts e recursos MCP

Além das ferramentas, o servidor oferece dois prompts e um recurso. Clientes que não os suportam continuam usando as ferramentas.

- **`brief`** (`agent`, `project`, opcionais): roteiro para consultar `get_brief` do projeto do repositório, resumir a próxima tarefa e assumi-la se combinar com o pedido. No Claude Code vira o comando `/mcp__nexo__brief`.
- **`handoff`** (`task`, `to`, opcionais): roteiro para marcar as etapas verificadas, escrever o handoff e transferir com `handoff_task` ou liberar a sessão. No Claude Code, `/mcp__nexo__handoff NEX-12 Lia`.
- **`nexo://task/<CHAVE>`**: o cartão em JSON, igual ao `get_task`. A lista de recursos traz as tarefas em andamento; qualquer tarefa pode ser lida pela chave, como `nexo://task/NEX-12`. É o mesmo endereço do link que abre o cartão no app.

Os prompts não leem o banco: só montam o texto. O recurso passa pelas mesmas ações e permissões das ferramentas, então um agente convidado só lê o próprio projeto.

### Linha de comando para hooks e statusline

O mesmo executável do servidor MCP aceita três comandos curtos, para scripts que não passam pelo modelo: hooks do Claude Code e do Codex, statusline e automações. Eles falam com o app aberto pela chave local e usam as mesmas ações do MCP.

```sh
alias nexo='"$HOME/Applications/Nexo.app/Contents/MacOS/node" "$HOME/Applications/Nexo.app/Contents/Resources/mcp.cjs"'

nexo brief --agent Lua            # próxima tarefa e ação sugerida
nexo brief --agent Lua --short    # uma linha, para statusline
nexo note --agent Lua "Migração validada"
git diff --stat | nexo note --agent Lua --analysis -
nexo release --agent Lua          # libera a sessão ao fim da conversa
nexo link --agent Lua             # depois do push: põe o commit atual no rastro da tarefa citada
nexo open NEX-12                  # abre o cartão no app (nexo open NEX abre o projeto)
nexo hooks install                # hooks do Claude Code; nexo hooks remove desfaz
nexo hooks install --client codex # hooks do Codex, em ~/.codex/hooks.json
```

- O projeto vem do repositório git da pasta atual. Informe `--project CHAVE` ou `NEXO_PROJECT` fora de um repositório. O agente vem de `--agent` ou `NEXO_AGENT`.
- `note` e `release` valem para a tarefa em andamento do agente; `--task NEX-12` escolhe outra. `--json` devolve a resposta da ação.
- `brief` só consulta: não reserva tarefa nem cria sessão. A CLI não assume tarefas; isso continua com `claim_next` no MCP.
- `release` só encerra a sessão da mesma conversa. A CLI lê o ID da conversa em `NEXO_CLIENT_SESSION_ID`, `CODEX_THREAD_ID` ou `CLAUDE_CODE_SESSION_ID`, e ele precisa ser o `externalId` da sessão ativa. Uma nota da mesma conversa entra nessa sessão, sem abrir outra.
- Código de saída: `0` feito, `1` recusado, `2` Nexo fechado ou chave ausente. Em hooks, trate `2` como aviso para não interromper a conversa.
- `open` monta o link `nexo://task/CHAVE-N` ou `nexo://project/CHAVE` e o entrega ao macOS. Só aceita chave nesse formato.

### Hooks do Claude Code

`mcp.cjs install` (ou só `nexo hooks install`) grava dois hooks em `~/.claude/settings.json`:

- **SessionStart**: em um repositório vinculado a um projeto, o Claude Code recebe como contexto um resumo curto, com a chave do projeto, as regras, as tarefas em andamento e a próxima da fila. Nada é reservado.
- **SessionEnd**: libera a sessão que a própria conversa deixou ativa, pelo `session_id` do evento. Responsável e etapas ficam como estão. O trabalho segue em processo solto, porque o Claude Code dá 1,5 s para os hooks de fim de sessão.

O hook `Stop` fica de fora de propósito: ele dispara ao fim de cada resposta e encerraria a sessão no meio do trabalho. Os hooks do Nexo terminam com o marcador `# nexo-hooks`; instalar de novo troca só essas entradas, e `nexo hooks remove` tira só elas. Os demais hooks e ajustes do arquivo são preservados, com a mesma indentação. Se `settings.json` não for um JSON válido, o instalador avisa e não mexe nele. Fora de um projeto do Nexo, com o app fechado ou em qualquer erro, o hook sai em silêncio e não atrasa a conversa.

### Tokens e custo

O hook `SessionStart` informa ao servidor MCP da conversa onde fica o registro local dela. Ao fim de cada execução (e no máximo a cada dois minutos), o servidor lê esse registro e grava o uso, sem esperar a conversa acabar; o Codex entra pelo registro `rollout`, só com tokens, porque não há tabela de preços para ele. No fim da conversa, o hook `SessionEnd` confere de novo e lê o registro local da conversa (`transcript_path`, mais os subagentes) e soma os tokens de cada resposta: entrada, saída, leitura e escrita de cache, por modelo. Cada resposta entra na execução do Nexo que estava aberta naquele momento, então o uso fica por tarefa. O que foi gasto fora de uma tarefa não é contado.

- O cartão mostra o total e o uso de cada sessão na aba **Sessões**; `get_task` devolve a soma em `totals.usage` e `list_sessions` traz `usage` por execução.
- **Métricas** mostra tokens e custo por provedor e modelo e as dez tarefas de maior custo na janela; `metrics` devolve o mesmo em `usage` e `usageByTask`.
- O custo é uma **estimativa** em dólares pela [tabela pública da API](https://platform.claude.com/docs/en/about-claude/pricing), conferida em 21/12/2026 e guardada em [`server/usage.ts`](server/usage.ts). Não inclui lote, modo rápido nem residência de dados, e em plano por assinatura não é o valor cobrado. Modelo fora da tabela fica com os tokens e sem custo.
- O uso só é gravado quando a conversa termina e a sessão do Nexo tem o ID dela (`externalId`). Rodar de novo substitui o valor.
- Codex e Antigravity ainda não entram: falta confirmar uma fonte de uso documentada nesses clientes.

### Hooks do Codex

O Codex usa os mesmos eventos e o mesmo formato. `mcp.cjs install` (ou `nexo hooks install --client codex`) grava `SessionStart` e `SessionEnd` em `~/.codex/hooks.json`, ou em `$CODEX_HOME/hooks.json`.

- O Codex só executa um hook novo ou alterado depois que você o aprova: abra o Codex, digite `/hooks` e confie nas duas entradas do Nexo. O instalador não mexe nessa aprovação.
- As entradas do Nexo vão para o fim de cada evento. O Codex guarda a aprovação pela posição do hook no arquivo, então as dos outros hooks continuam valendo.
- O Codex não entrega o ID da conversa ao servidor MCP. Por isso o resumo do início traz esse ID e pede que o agente o informe em `clientSessionId`; é com ele que o `SessionEnd` libera a sessão certa.
- `nexo hooks remove --client codex` tira só as entradas do Nexo.

## GitHub

Vincule um repositório de `github.com` ao projeto. Para repositórios privados ou publicação, entre pelo [GitHub CLI](https://cli.github.com/) com `gh auth login` e clique em **Verificar acesso**. Quando definidas no processo, `GITHUB_TOKEN` e `GH_TOKEN` têm precedência sobre o CLI, nessa ordem.

- **Acompanhar o repositório.** Abra o GitHub no cabeçalho para ver a branch padrão, Actions, verificações, issues, PRs, marcos e versões. Expanda um PR para conferir revisões e resultados por commit.
- **Buscar eventos.** Inclua `APP-08` em um commit, título ou corpo de PR, issue ou nome da branch de um PR. O Nexo relaciona a atividade ao cartão. A aba **GitHub** da tarefa também aceita links do mesmo repositório.
- **Importar.** A importação cria ou atualiza tarefas a partir de issues abertas e fechadas, além de trazer comentários. Pull requests aparecem como eventos. Exclusões remotas preservam os registros locais.
- **Publicar.** Após autorização explícita, envie título, descrição e estado da tarefa para a issue principal. A publicação de um comentário é uma ação separada. Análises e próximos passos ficam no Nexo. Se a rede cair durante o envio, confira o estado remoto antes de repetir.

A busca automática de eventos ocorre a cada cinco minutos enquanto o app está em execução e pode ser desligada em **Configurações → Preferências**. A busca cobre até 30 dias e lê até 300 registros por rota. Veja o [inventário das 1.295 operações REST](docs/github-rest.csv) e o [guia das 22 operações integradas](docs/GITHUB.md) para conferir permissões, limites e tratamento de conflitos.

## Compartilhar um projeto

No cabeçalho, abra **Compartilhar projeto → Acessos**. Escolha o papel, defina a validade de 1 a 365 dias e gere o convite. Para um agente, cadastre antes o nome e o provedor no projeto. A chave aparece uma única vez. Envie o endereço e a chave por canais privados separados.

| Papel | Entrada | O que pode fazer |
| --- | --- | --- |
| **Leitor** | Portal `/guest/` | Ver quadro, detalhes, próximo passo e comentários. |
| **Editor** | Portal `/guest/` | Também criar, renomear e mover cartões, marcar etapas e comentar. |
| **Agente MCP** | Endpoint `/mcp` | Consultar o contexto e as análises, assumir trabalho e atualizar tarefas dentro do projeto autorizado. |

O portal atualiza o quadro a cada dez segundos e oculta análises internas. O aplicativo recebe atualizações ao vivo do PostgreSQL. Em **Auditoria**, confira os 250 eventos de acesso mais recentes. Em **Acessos**, revogue um convite a qualquer momento.

Para autorizar clientes pessoais deste Mac a administrar um projeto, ative **Permissões dos agentes → Administração via MCP**. A opção fica desligada por padrão e vale para o perfil e projeto atuais. A ferramenta `manage_access` lista acessos, consulta auditoria, propõe convites e revoga um acesso por ID com `confirm: true`. Para um convite proposto, revise os dados em **Acessos** e clique em **Gerar convite privado**. A chave aparece apenas no app. A mesma autorização permite gerenciar bloqueios, arquivamento e políticas com `update_project`.

Endereços `127.0.0.1` funcionam no próprio computador. Para acesso de outros dispositivos, configure um túnel privado ou [publique o serviço em uma VPS com HTTPS](docs/VPS.md). Preserve as credenciais do banco e o token pessoal do Mac.

<details>
<summary>Ver a administração do projeto e o portal de convidados</summary>

![Configurações de administração do projeto no aplicativo](docs/admin.png)

![Portal de convidados com o quadro compartilhado](docs/guest.png)

</details>

## Atalhos

| Ação | Atalho | Ação | Atalho |
| --- | --- | --- | --- |
| Buscar no projeto | ⌘K | Minhas tarefas | ⌘⇧F |
| Nova tarefa | ⌘N ou C | Salvar tarefa | ⌘Enter |
| Novo projeto | ⌘⇧N | Ocultos e lixeira | ⌘⇧L |
| Tarefas, atividade e métricas | ⌘1, ⌘2, ⌘3 | Agentes MCP | ⌘⇧M |
| Alternar barra lateral | ⌘B | Configurações | ⌘, |
| Fechar painel | Esc | Recarregar | ⌘R |
| Ocultar janela e manter o servidor local | ⌘W | Encerrar o Nexo | ⌘Q |

## Dados e backup

Os rascunhos são privados e ficam na pasta de permissões do perfil no Mac. O backup do PostgreSQL guarda os cartões enviados e o histórico. Rascunhos, preferências, chaves locais e a identidade do perfil ficam fora do dump. Antes de trocar de computador, finalize ou copie os rascunhos e redirecione solicitações pendentes destinadas ao perfil antigo.

O PostgreSQL guarda projetos, tarefas, histórico, notas, sessões, convites e vínculos do GitHub. O aplicativo usa `LISTEN/NOTIFY` e Server-Sent Events para refletir as mudanças confirmadas. Ler ou gravar tarefas exige conexão com o banco.

Para um banco fora do deploy gerenciado (PostgreSQL próprio, direto ou por SSH), agende o backup a partir do Mac com `bash scripts/backup-remote.sh schedule 03:30`. O script roda o `pg_dump` no servidor pela mesma conexão do app, valida a cópia com `pg_restore -l`, guarda as 14 mais recentes em `backups/` e registra o resultado em **Sistema**.

No Mac, proteja `~/Library/Application Support/Nexo/`. A pasta contém `config.env`, os perfis em `profiles/`, as preferências em `preferences.json` e o token HTTP em `mcp-token`. Arquivos de conexão contêm credenciais.

No modo nativo, o PostgreSQL usa um cluster próprio em `~/.local/share/nexo-postgres/`. Consulte o [procedimento de backup e troca de computador](docs/INSTALACAO.md#backup-e-troca-de-computador). O banco permanece disponível para processos MCP independentes após encerrar o app.

<details>
<summary>Variáveis de conexão e cópia do banco Docker local</summary>

| Parâmetro | Função |
| --- | --- |
| `NEXO_HOME` | Diretório local de configurações e token. |
| `DATABASE_URL` em `config.env` | URI da conexão ativa. O Nexo ignora a variável genérica herdada do ambiente. |
| `NEXO_DATABASE_URL` no ambiente | Substitui o arquivo e desabilita a troca pelo aplicativo. |
| `NEXO_SSH_HOST` | Alias SSH ou `usuario@host`. Com túnel, indique `127.0.0.1` na URI e a porta do banco no servidor. |
| `NEXO_PROFILE` em `config.env` | Nome exibido para a conexão. |
| `NEXO_MCP_PORT` | Porta HTTP local, por padrão `47831`. |

Para o banco criado em **Neste Mac → Docker**, execute no host Docker. O comando cria uma cópia em formato personalizado e verifica se o índice pode ser lido.

```bash
umask 077
arquivo="nexo-$(date +%Y%m%d-%H%M%S).dump"
docker exec nexo-postgres pg_dump -U postgres -d nexo -Fc > "$arquivo" &&
  docker exec -i nexo-postgres pg_restore --list < "$arquivo" > /dev/null
```

Proteja também as credenciais do instalador em `~/.local/share/nexo-db/`. Guarde cópias criptografadas fora do host e teste a restauração em um banco separado.

</details>

Para a implantação com Redis e MCP, siga as [instruções de backup e restauração da VPS](docs/VPS.md#cópias-de-segurança-e-restauração). Em bancos externos, use a política do servidor ou uma versão compatível do `pg_dump`.

## Desenvolvimento

O aplicativo usa Swift, AppKit e WKWebView. A interface em React e os serviços em TypeScript são empacotados com esbuild. O pacote inclui ícones próprios, GitHub Octicons e marcas de provedores do Lobe Icons.

Prepare um Mac com [Node.js 24 oficial](https://nodejs.org/), Xcode com Swift 6 e SDK do macOS 14 ou posterior, ferramentas de servidor PostgreSQL e Chrome. O [guia de contribuição](CONTRIBUTING.md) detalha o ambiente.

```bash
npm ci
npm run build
npm test
npm run test:ui
npm run test:management
npm run test:native -- --ui
npm run test:install
node tests/github-ui.mjs
npm run desktop
```

O pacote fica em `build/Nexo.app`. As suítes de banco criam instâncias temporárias com sockets privados ou uma porta local descartável. A interface usa Chrome em segundo plano e grava capturas em `build/check/`. Com Docker local, execute `npm run test:installer` e `npm run test:vps`. Para gerar ZIP e SHA-256, use `npm run release`.

### Documentação

[Instalação local e por SSH](docs/INSTALACAO.md) · [Handoff entre agentes](docs/HANDOFF.md) · [Espaço no Mac](docs/ESPACO.md)

[Guia de recursos](docs/RECURSOS.md) · [Arquitetura e dados](docs/ARQUITETURA.md) · [Integração GitHub](docs/GITHUB.md) · [VPS e HTTPS](docs/VPS.md) · [Distribuição para macOS](macos/RELEASE.md) · [Contribuições](CONTRIBUTING.md)

## Autoria e licença

Criado por **Rodrigues ([@rodrillet](https://github.com/rodrillet))** e colaboradores do Nexo.

A [licença MIT](LICENSE) permite usar, modificar, distribuir e vender cópias do Nexo. Inclua o aviso de direitos autorais e o texto da licença em todas as cópias ou porções substanciais do software. Componentes de terceiros seguem suas próprias licenças.
