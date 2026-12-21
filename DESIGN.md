---
name: 'Nexo'
description: 'Aplicativo de projetos e tarefas para macOS, com agentes conectados por MCP.'
colors:
  canvas: '#090909'
  base: '#131313'
  side: '#171717'
  card: '#212121'
  raised: '#282828'
  hover: '#2e2e2e'
  item: '#2a2a2a'
  edge: 'rgba(255, 255, 255, 0.07)'
  border: 'rgba(255, 255, 255, 0.13)'
  strong: 'rgba(255, 255, 255, 0.3)'
  ink: '#ededed'
  text: '#c8c8c8'
  muted: '#a6a6a6'
  dim: '#999999'
  primary: '#ededed'
  selected: '#2c2c2c'
  accent: '#b09dff'
  green: '#53d89e'
  yellow: '#f3b751'
  red: '#fe8386'
  blue: '#80aefd'
  pink: '#ee93c3'
  teal: '#61d6cc'
  light-canvas: '#ededed'
  light-base: '#fcfcfc'
  light-side: '#f5f5f5'
  light-card: '#fff'
  light-item: '#e9e9e9'
  light-raised: '#fff'
  light-hover: '#ececec'
  light-edge: 'rgba(0, 0, 0, 0.08)'
  light-border: 'rgba(0, 0, 0, 0.14)'
  light-strong: 'rgba(0, 0, 0, 0.32)'
  light-ink: '#171717'
  light-text: '#404040'
  light-muted: '#5e5e5e'
  light-dim: '#626262'
  light-primary: '#171717'
  light-selected: '#e2e2e2'
  light-accent: '#6244ce'
  light-green: '#0c6b47'
  light-yellow: '#855403'
  light-red: '#b03633'
  light-blue: '#2b65b5'
  light-pink: '#b33779'
  light-teal: '#006965'
  primary-hover: '#d6d6d6'
  light-primary-hover: '#303030'
  surface: '#1a1a1a'
  light-surface: '#f2f2f2'
  card-edge: 'rgba(255, 255, 255, 0.09)'
  light-card-edge: 'rgba(0, 0, 0, 0.1)'
  on-primary: '#0a0a0a'
  light-on-primary: '#fafafa'
  high: '#ff9464'
  light-high: '#a3451a'
typography:
  headline:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '26px'
    fontWeight: 620
    lineHeight: 1.3
    letterSpacing: '-.038em'
  dialog:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '17px'
    fontWeight: 590
    lineHeight: 1.45
    letterSpacing: '-.025em'
  detail:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '22px'
    fontWeight: 620
    lineHeight: 1.3
    letterSpacing: '-.03em'
  title:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '14.5px'
    fontWeight: 520
    lineHeight: 1.4
    letterSpacing: '-.018em'
  body:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '13px'
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: '-.012em'
  description:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '13.5px'
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: '-.012em'
  label:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '11.5px'
    fontWeight: 510
    lineHeight: '21px'
    letterSpacing: '-.005em'
  code:
    fontFamily: 'Geist Mono, monospace'
    fontSize: '11.5px'
    fontWeight: 450
    lineHeight: 1.45
    letterSpacing: '.01em'
  metric:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '29px'
    fontWeight: 560
    lineHeight: 1.45
    letterSpacing: '-.03em'
  control:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '12.5px'
    fontWeight: 500
    lineHeight: 1
    letterSpacing: '-.012em'
  navigation:
    fontFamily: 'Geist, -apple-system, sans-serif'
    fontSize: '13.5px'
    fontWeight: 460
    lineHeight: 1.3
    letterSpacing: '-.012em'
rounded:
  tag: '6px'
  count: '6px'
  icon: '6px'
  control: '8px'
  card: '8px'
  menu: '12px'
  lane: '16px'
  dialog: '16px'
  avatar: '50%'
spacing:
  tags: '4px'
  inline: '7px'
  row: '9px'
  stack: '12px'
  gap: '16px'
  form: '18px'
  section: '24px'
  pad: '30px'
components:
  button-primary:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.on-primary}'
    rounded: '{rounded.control}'
    height: '32px'
    padding: '0 11px'
  button-primary-hover:
    backgroundColor: '{colors.primary-hover}'
  button-new:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.on-primary}'
    rounded: '{rounded.control}'
    height: '35px'
    padding: '0 10px 0 12px'
  button-secondary:
    backgroundColor: '{colors.card}'
    textColor: '{colors.text}'
    typography: '{typography.control}'
    rounded: '{rounded.control}'
    height: '32px'
    padding: '0 11px'
  button-secondary-hover:
    backgroundColor: '{colors.hover}'
    textColor: '{colors.ink}'
  button-icon:
    textColor: '{colors.muted}'
    rounded: '{rounded.icon}'
    size: '30px'
  input:
    backgroundColor: '{colors.base}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    padding: '9px 11px'
    width: '100%'
  navigation:
    textColor: '{colors.text}'
    typography: '{typography.navigation}'
    height: '36px'
    rounded: '{rounded.control}'
    padding: '0 11px'
  navigation-active:
    backgroundColor: '{colors.selected}'
    textColor: '{colors.ink}'
  chip:
    rounded: '{rounded.tag}'
    typography: '{typography.label}'
    padding: '0 7px'
    height: '21px'
  card:
    backgroundColor: '{colors.card}'
    textColor: '{colors.ink}'
    rounded: '{rounded.card}'
    padding: '12px 12px 11px'
  card-hover:
    backgroundColor: '{colors.raised}'
  stage-count:
    textColor: '{colors.muted}'
    rounded: '{rounded.count}'
    height: '21px'
    padding: '0 5px'
  dialog:
    backgroundColor: '{colors.side}'
    textColor: '{colors.ink}'
    width: '506px'
    rounded: '{rounded.dialog}'
  drawer:
    backgroundColor: '{colors.side}'
    textColor: '{colors.ink}'
    width: 'min(575px, 68vw)'
    height: '100dvh'
  button-icon-tiny:
    textColor: '{colors.muted}'
    rounded: '{rounded.tag}'
    size: '24px'
---

# Design System: Nexo

## Overview

**Creative North Star: "O quadro de tarefas"**

Quem abre o Nexo precisa reconhecer o projeto, conferir o que está em andamento e identificar quem assumiu cada tarefa. A navegação fica à esquerda. O quadro ocupa o restante da janela e alinha até 24 colunas associadas a quatro fases.

O título de cada tarefa recebe o maior contraste do cartão. Código, prioridade, responsável, etiquetas e prazo ficam em posições previsíveis. O painel de detalhes preserva o quadro ao fundo enquanto a pessoa consulta o próximo passo, a discussão e o histórico.

**Key Characteristics:**

- Colunas neutras com símbolo de fase colorido, nome e contagem.
- Pretos e cinzas sem matiz, borda de 1 px entre superfícies e ação principal clara.
- Cor reservada a estado, etiquetas e avatares de agentes.
- Identificadores monoespaçados e números tabulares.
- Densidade adaptada à janela do macOS.

## Colors

A direção é "Grafite neutro": pretos e cinzas sem matiz, separados por borda de 1 px. Todos os tokens ficam em `web/tokens.css`, única fonte de cor, raio, espaço e movimento. O tema claro troca as superfícies por cinzas claros e branco. Os tokens com prefixo `light-` correspondem às mesmas funções em `.app[data-theme=light]`.

### Primary

- **Claro sobre escuro** (`primary` com texto `on-primary`) preenche a ação principal. No tema claro, a relação se inverte.
- **Lavanda** (`accent`) é o único destaque: foco de teclado, links, ponto de inserção ao reordenar e a etapa de revisão. Seleção e navegação ativa usam cinza (`selected`) com texto `ink`.

### Neutral

- **Camadas** (`canvas`, `base`, `surface`, `card`, `raised`) sobem em degraus visíveis: janela e barra lateral, painel de conteúdo, coluna, cartão e menus. A hierarquia aparece pelo tom; a borda só confirma. `side` fica meio degrau acima de `base` e serve a diálogos, cabeçalhos de lista e realce sob o ponteiro.
- **Painel de conteúdo**: a área de trabalho é uma superfície única sobre a janela, com respiro de 8 px, borda fina e raio de 12 px. A barra lateral fica no tom da janela, sem divisória.
- **Divisórias** (`edge`, `card-edge`, `border`, `strong`) são branco translúcido no escuro e preto translúcido no claro, para valerem sobre qualquer camada. Separam áreas, delimitam cartões e controles e realçam o cartão sob o ponteiro.
- **Contraste alto**: a preferência Contraste, em Configurações, reforça divisórias e texto secundário por variável (`data-contrast='high'`), sem segundo tema.
- **Texto** (`ink`, `text`, `muted`, `dim`) diferencia títulos, conteúdo, metadados e ações discretas. Todas as combinações de texto e superfície têm contraste mínimo de 4,5:1 nos dois temas.

### Estados

| Etapa        | Cor     | Símbolo                      |
| ------------ | ------- | ---------------------------- |
| A fazer      | Cinza   | Círculo tracejado            |
| Em andamento | Âmbar   | Meio círculo preenchido      |
| Em revisão   | Lavanda | Três quartos preenchidos     |
| Concluído    | Verde   | Círculo com marca de seleção |

A coluna não recebe fundo, borda nem filete da cor da etapa: a cor aparece só no símbolo. Verde também indica conexão ao vivo, etapas completas e pull request aberto. Lavanda marca pull request integrado. Vermelho marca pull request fechado. O prazo vencido de uma tarefa aberta fica vermelho. O ícone e o texto identificam a prioridade. A seta azul para baixo indica baixa, o sinal de igualdade âmbar indica média, a seta dupla laranja indica alta e a sirene vermelha indica urgência.

## Typography

As fontes variáveis Geist e Geist Mono da Vercel são carregadas localmente em WOFF2. As alternativas são a fonte do sistema e a família monoespaçada do navegador.

| Uso     | Tamanho e peso | Aplicação                                   |
| ------- | -------------- | ------------------------------------------- |
| Página  | 13 px, 560     | Área atual na trilha da barra superior      |
| Detalhe | 22 px, 620     | Título completo da tarefa                   |
| Cartão  | 14 px, 550     | Até duas linhas com entrelinha de 1,35      |
| Corpo   | 13 px, 400     | Controles e dados gerais                    |
| Leitura | 13,5 px, 400   | Parágrafos com entrelinha de 1,65           |
| Código  | 11,5 px, 450   | Geist Mono para identificadores como ORB-08 |

Geist Mono também diferencia atalhos e configuração MCP. Use números tabulares nos prazos e nas contagens para manter o alinhamento durante as atualizações.

## Layout

A barra superior mede 48 px e reúne a trilha (Projetos, projeto e área atual), o progresso e a ação principal Nova tarefa. Logo abaixo, uma única linha de ferramentas com controles de 32 px agrupa Kanban e Lista à esquerda, responsáveis, filtros e ordenação à direita. Não há faixa de título: em 1440 × 900 o primeiro cartão começa a 150 px do topo. O quadro rola sob cabeçalhos de 42 a 47 px. As contagens permitem filtrar por situação.

A janela nativa tem mínimo de 780 × 560 px. Abaixo de 980 px de largura, o menu lateral fica disponível sobre o quadro. As colunas, os títulos e os metadados se adaptam à largura útil do contêiner. Em monitores ultrawide, o conteúdo do quadro ocupa até 2200 px e os cartões ganham espaço e corpo de texto maiores. A pessoa também pode optar pela densidade compacta.

## Elevation & Depth

As superfícies permanentes usam diferenças de tom e bordas de 1 px. Menus, diálogos e avisos flutuantes usam sombra. A abertura de um diálogo aplica um fundo escuro com 48% de opacidade sobre o quadro.

O painel de detalhes entra pela direita em 220 ms. Os diálogos centrais aparecem em 180 ms, menus em 160 ms e avisos em 220 ms, sempre com saída suave (`--ease-out`). Botões encolhem para 96% ao pressionar e o cartão solto pulsa o contorno uma vez. Cartões em repouso não têm sombra; ela aparece só sob o ponteiro, com um fio de luz de 1 px no topo, o mesmo de menus e diálogos. A preferência do sistema por movimento reduzido desativa animações e transições.

## Shapes

A escala de raio tem quatro degraus: 6 px em etiquetas, contagens e botões de ícone, 8 px em controles e cartões, 12 px em menus e 16 px em colunas e diálogos. O cartão (8) somado ao respiro da coluna (8) dá o raio da coluna (16). Os raios ficam nos tokens `--r-*` de `web/tokens.css`. O painel lateral ocupa a altura da janela e tem cantos retos. Os avatares são circulares. A marca `macos/mark.svg` também fornece a geometria do ícone do aplicativo.

## Components

### Ações e campos

O botão Nova tarefa mede 32 px de altura e exibe o atalho C. Filtrar e Ordenar medem 32 px. O foco de teclado usa contorno de 2 px, afastado 2 px. Campos de texto recebem borda de destaque ao ganhar foco. Botões indisponíveis usam 54% de opacidade.

### Navegação e responsáveis

A página ativa recebe texto `ink` e fundo cinza. O projeto atual mantém seu ícone e um ponto na lateral direita. Avatares exibem o logotipo do agente, as iniciais da pessoa ou um contorno tracejado para tarefas sem responsável.

### Cartão e lista

No quadro, o topo reúne a chave e a prioridade. O título atravessa o cartão em até duas linhas. A linha de evidência mostra etiqueta, etapas concluídas no formato 2/5, o estado do pull request vinculado e a contagem de comentários, cada item com ícone. O rodapé identifica o responsável, a origem da sessão (Orca, Terminal, Claude Desktop) e o prazo. Um ponto verde ao lado da origem indica sessão em execução.

Quando o cartão muda de etapa, ele desliza da posição antiga até a nova em 280 ms com `--ease-out`, e os vizinhos acompanham (`web/stage-motion.ts`). Com "reduzir movimento" ativo, o cartão surge no destino com esmaecimento de 160 ms.

Na lista, preserve as etapas e alinhe as colunas de chave, tarefa, prioridade, responsável, data de criação e prazo. Títulos longos podem ocupar duas linhas.

### Fluxo de tarefa e detalhes

A criação e a edição compartilham os passos Tarefa, Responsável e prazo e Plano de trabalho. O salvamento rápido funciona assim que há um título válido. O painel de detalhes reúne atributos, checklist, descrição e próximo passo. As abas Discussão, Sessões, GitHub e Histórico separam as informações complementares.

### Atividade e métricas

A linha do tempo agrupa eventos por dia e permite filtrar por tipo ou participante. Os indicadores de métricas ficam acima da série de entregas e da distribuição por etapa. A parte inferior permite consultar prazos e entregas por responsável.

### Administração, monitor e convidados

O painel do projeto separa etapas, badges, agentes, acessos e auditoria. No monitor, indique o estado dos serviços com texto e sinal visual. O portal de convidados admite telas menores e organiza as etapas em uma única coluna em celulares. Ações permanentes exigem confirmação digitada no aplicativo.

### Iconografia

Use as formas vetoriais de web/icons.tsx para a interface. O traço não escala com o ícone: 1,4 px na tela e 1,15 px até 13 px. Preserve as marcas originais de provedores e serviços. Botões de ícone recebem nome acessível e as dicas de contexto devem explicar o efeito da ação.

## Do's and Don'ts

### Do

- Combine cor, símbolo e nome ao identificar uma etapa.
- Exiba o título completo e o próximo passo no detalhe da tarefa.
- Preserve a ordem manual ao alternar entre Kanban e Lista.
- Reserve espaço para os controles nativos da janela.

### Don't

- Não aplique sombra a cada cartão do quadro.
- Não risque o título de uma tarefa concluída. Reduza seu contraste usando `text`.
- Não use a cor como único sinal de prioridade.
- Não apresente um projeto de exemplo como atividade real.
