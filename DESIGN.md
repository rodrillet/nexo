---
name: "Nexo"
description: "Aplicativo de projetos e tarefas para macOS, com agentes conectados por MCP."
colors:
  base: "#0e0f11"
  side: "#131416"
  card: "#1c1d21"
  raised: "#24252a"
  hover: "#2a2b31"
  item: "#26272d"
  edge: "#25262b"
  border: "#303137"
  strong: "#4f5059"
  ink: "#f4f4f6"
  text: "#cdcfd6"
  muted: "#a3a5b0"
  dim: "#8d8f9b"
  primary: "#7760eb"
  selected: "#2b2740"
  accent: "#b09dff"
  green: "#53d89e"
  yellow: "#f3b751"
  red: "#fe8386"
  blue: "#80aefd"
  pink: "#ee93c3"
  teal: "#61d6cc"
  light-base: "#f7f8fa"
  light-side: "#f0f1f5"
  light-card: "#fff"
  light-item: "#e6e7ed"
  light-raised: "#fff"
  light-hover: "#e8e9f0"
  light-edge: "#e2e3e9"
  light-border: "#d9dae2"
  light-strong: "#b0b1bf"
  light-ink: "#18181f"
  light-text: "#3f4050"
  light-muted: "#5f6170"
  light-dim: "#686a78"
  light-primary: "#674dda"
  light-selected: "#e6e1fa"
  light-accent: "#6244ce"
  light-green: "#128056"
  light-yellow: "#9d6304"
  light-red: "#c34743"
  light-blue: "#2b65b5"
  light-pink: "#b33779"
  light-teal: "#007c78"
  primary-hover: "#6d50de"
  light-primary-hover: "#5b41cc"
  surface: "#16171a"
  light-surface: "#eef0f4"
  card-edge: "#2c2d33"
  light-card-edge: "#dfe0e7"
  white: "#fff"
  high: "#ff9464"
  light-high: "#c05524"
typography:
  headline:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "26px"
    fontWeight: 620
    lineHeight: 1.3
    letterSpacing: "-.038em"
  dialog:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "17px"
    fontWeight: 590
    lineHeight: 1.45
    letterSpacing: "-.025em"
  detail:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "22px"
    fontWeight: 620
    lineHeight: 1.3
    letterSpacing: "-.03em"
  title:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "14.5px"
    fontWeight: 520
    lineHeight: 1.4
    letterSpacing: "-.018em"
  body:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "-.012em"
  description:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: "-.012em"
  label:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "11.5px"
    fontWeight: 510
    lineHeight: "21px"
    letterSpacing: "-.005em"
  code:
    fontFamily: "Geist Mono, monospace"
    fontSize: "11.5px"
    fontWeight: 450
    lineHeight: 1.45
    letterSpacing: ".01em"
  metric:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "29px"
    fontWeight: 560
    lineHeight: 1.45
    letterSpacing: "-.03em"
  control:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "12.5px"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "-.012em"
  navigation:
    fontFamily: "Geist, -apple-system, sans-serif"
    fontSize: "13.5px"
    fontWeight: 460
    lineHeight: 1.3
    letterSpacing: "-.012em"
rounded:
  tag: "5px"
  count: "6px"
  icon: "7px"
  control: "8px"
  menu: "11px"
  card: "11px"
  lane: "14px"
  dialog: "16px"
  avatar: "50%"
spacing:
  tags: "4px"
  inline: "7px"
  row: "9px"
  stack: "12px"
  gap: "16px"
  form: "18px"
  section: "24px"
  pad: "30px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 11px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-new:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
    rounded: "{rounded.control}"
    height: "35px"
    padding: "0 10px 0 12px"
  button-secondary:
    backgroundColor: "{colors.card}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 11px"
  button-secondary-hover:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.ink}"
  button-icon:
    textColor: "{colors.muted}"
    rounded: "{rounded.icon}"
    size: "30px"
  input:
    backgroundColor: "{colors.base}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "9px 11px"
    width: "100%"
  navigation:
    textColor: "{colors.text}"
    typography: "{typography.navigation}"
    height: "36px"
    rounded: "{rounded.control}"
    padding: "0 11px"
  navigation-active:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.accent}"
  chip:
    rounded: "{rounded.tag}"
    typography: "{typography.label}"
    padding: "0 7px"
    height: "21px"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "11px 12px 10px"
  card-hover:
    backgroundColor: "{colors.raised}"
  stage-count:
    backgroundColor: "{colors.item}"
    textColor: "{colors.muted}"
    rounded: "{rounded.count}"
    height: "21px"
    padding: "0 5px"
  dialog:
    backgroundColor: "{colors.side}"
    textColor: "{colors.ink}"
    width: "506px"
    rounded: "{rounded.dialog}"
  drawer:
    backgroundColor: "{colors.side}"
    textColor: "{colors.ink}"
    width: "min(575px, 68vw)"
    height: "100dvh"
  button-icon-tiny:
    textColor: "{colors.muted}"
    rounded: "{rounded.tag}"
    size: "24px"
---

# Design System: Nexo

## Overview

**Creative North Star: "O quadro de tarefas"**

Quem abre o Nexo precisa reconhecer o projeto, conferir o que está em andamento e identificar quem assumiu cada tarefa. A navegação fica à esquerda. O quadro ocupa o restante da janela e alinha até 24 colunas associadas a quatro fases.

O título de cada tarefa recebe o maior contraste do cartão. Código, prioridade, responsável, etiquetas e prazo ficam em posições previsíveis. O painel de detalhes preserva o quadro ao fundo enquanto a pessoa consulta o próximo passo, a discussão e o histórico.

**Key Characteristics:**

- Colunas com cor, nome, símbolo de fase e contagem próprios.
- Fundo neutro, cartões discretos e ação principal violeta.
- Identificadores monoespaçados e números tabulares.
- Densidade adaptada à janela do macOS.

## Colors

A paleta padrão usa grafite frio. O tema claro troca as superfícies por cinzas claros e branco. Os tokens com prefixo `light-` correspondem às mesmas funções em `.app[data-theme=light]` de `web/style.css`.

### Primary

- **Violeta** (`primary`) preenche ações principais e as barras de entregas por dia.
- **Lavanda** (`accent`) indica seleção, foco, links, revisão e o ponto de inserção ao reordenar. O fundo `selected` acompanha a navegação ativa.

### Neutral

- **Grafite** (`base`, `side`, `surface`, `card`, `raised`) sobe em camadas: área de trabalho, barra lateral, coluna, cartão e menus. Cada camada clareia um passo no tema escuro.
- **Divisórias** (`edge`, `border`, `strong`) separam áreas, delimitam controles e realçam o cartão sob o ponteiro.
- **Texto** (`ink`, `text`, `muted`, `dim`) diferencia títulos, conteúdo, metadados e ações discretas.

### Estados

| Etapa | Cor | Símbolo |
| --- | --- | --- |
| A fazer | Cinza | Círculo tracejado |
| Em andamento | Âmbar | Meio círculo preenchido |
| Em revisão | Lavanda | Três quartos preenchidos |
| Concluído | Verde | Círculo com marca de seleção |

Verde também indica conexão ao vivo. O prazo vencido de uma tarefa aberta fica vermelho. O ícone e o texto identificam a prioridade. A seta azul para baixo indica baixa, o sinal de igualdade âmbar indica média, a seta dupla laranja indica alta e a sirene vermelha indica urgência.

## Typography

As fontes variáveis Geist e Geist Mono da Vercel são carregadas localmente em WOFF2. As alternativas são a fonte do sistema e a família monoespaçada do navegador.

| Uso | Tamanho e peso | Aplicação |
| --- | --- | --- |
| Página | 26 px, 620 | Tarefas, Atividade e Métricas |
| Detalhe | 22 px, 620 | Título completo da tarefa |
| Cartão | 14 px, 550 | Até duas linhas com entrelinha de 1,35 |
| Corpo | 13 px, 400 | Controles e dados gerais |
| Leitura | 13,5 px, 400 | Parágrafos com entrelinha de 1,65 |
| Código | 11,5 px, 450 | Geist Mono para identificadores como ORB-08 |

Geist Mono também diferencia atalhos e configuração MCP. Use números tabulares nos prazos e nas contagens para manter o alinhamento durante as atualizações.

## Layout

A barra superior mede 54 px. Abaixo dela ficam o título da área, o progresso e a ação principal. A barra de ferramentas agrupa Kanban e Lista à esquerda, responsáveis, filtros e ordenação à direita. O quadro rola sob cabeçalhos de 42 a 47 px. As contagens permitem filtrar por situação.

A janela nativa tem mínimo de 780 × 560 px. Abaixo de 980 px de largura, o menu lateral fica disponível sobre o quadro. As colunas, os títulos e os metadados se adaptam à largura útil do contêiner. Em monitores ultrawide, o conteúdo do quadro ocupa até 2200 px e os cartões ganham espaço e corpo de texto maiores. A pessoa também pode optar pela densidade compacta.

## Elevation & Depth

As superfícies permanentes usam diferenças de tom e bordas de 1 px. Menus, diálogos e avisos flutuantes usam sombra. A abertura de um diálogo aplica um fundo escuro com 48% de opacidade sobre o quadro.

O painel de detalhes entra pela direita em 220 ms. Os diálogos centrais aparecem em 180 ms, menus em 160 ms e avisos em 220 ms, sempre com saída suave (`--ease-out`). Botões encolhem para 96% ao pressionar e o cartão solto pulsa o contorno uma vez. Cartões em repouso não têm sombra; ela aparece só sob o ponteiro. A preferência do sistema por movimento reduzido desativa animações e transições.

## Shapes

Etiquetas têm raio de 5 px, contagens de 6 px e controles de 8 px. O raio cresce para 11 px nos cartões, 14 px nas colunas e 16 px nos diálogos. Os raios ficam nos tokens `--r-*` de `web/style.css`. O painel lateral ocupa a altura da janela e tem cantos retos. Os avatares são circulares. A marca `macos/mark.svg` também fornece a geometria do ícone do aplicativo.

## Components

### Ações e campos

O botão Nova tarefa mede 35 px de altura e exibe o atalho C. Filtrar e Ordenar medem 32 px. O foco de teclado usa contorno de 2 px, afastado 2 px. Campos de texto recebem borda de destaque ao ganhar foco. Botões indisponíveis usam 54% de opacidade.

### Navegação e responsáveis

A página ativa recebe texto lavanda e fundo violeta discreto. O projeto atual mantém seu ícone e um ponto na lateral direita. Avatares exibem o logotipo do agente, as iniciais da pessoa ou um contorno tracejado para tarefas sem responsável.

### Cartão e lista

No quadro, o topo reúne o código e a prioridade. O título atravessa o cartão. A área central mostra etiqueta, etapas concluídas, vínculos do GitHub e data de criação, conforme o espaço disponível. O rodapé identifica o responsável, a presença de sessão ativa, as notas e o prazo. Cabeçalho, contorno e fundo da coluna recebem a cor da etapa. O cartão permanece neutro. Uma cor personalizada marca o ponto ao lado da chave e realça a borda sob o ponteiro. A largura da coluna regula a densidade das informações. O menu de contexto atende tanto ao clique direito quanto ao botão de reticências.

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
