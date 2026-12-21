# Transferência de tarefas entre agentes

O Nexo registra três fatos separadamente. Quem criou a tarefa, quem iniciou a primeira execução e quem trabalha nela agora. Ao trocar de cliente, o próximo agente recebe o estado salvo no PostgreSQL. A conversa privada do cliente anterior continua no cliente de origem.

## Para o Google Antigravity

Conecte o [Antigravity CLI ou IDE](../README.md#conectar-agentes) e cadastre um agente com nome próprio, por exemplo Aurora, com o provedor `Antigravity`. Em uma transferência, defina `toAgent` como `Aurora`. Na sessão de destino, peça ao agente para consultar `get_brief` e executar `accept_handoff` com seu nome, o ID da tarefa e a versão retornada. Se as permissões do projeto limitam provedores ou nomes, autorize o Antigravity e o nome de destino. O modelo e o ID de sessão são opcionais e devem vir do cliente.

## Da sessão do Codex para o Claude

1. No mesmo projeto, cadastre os nomes estáveis em `create_agent`. Neste exemplo, Vega usa Codex e Lua usa Claude. O proprietário pode limitar os nomes e provedores autorizados.
2. Vega chama `get_brief` com `projectId` e `agent`. Se a próxima ação for `claim_next`, usa os mesmos dois campos para assumir ou retomar a execução.
3. Vega registra o progresso com `update_task`. Cada alteração devolve a nova `version`. Use esse valor na alteração seguinte.
4. Na própria sessão ativa, Vega chama `handoff_task`. A tarefa continua em andamento, o cronômetro pausa e a sessão de origem termina. Lua aparece como responsável com aceite pendente.
5. Lua abre o cliente conectado ao mesmo projeto e chama `get_brief`. Com `nextAction` igual a `accept_handoff`, usa `task.id` e `task.version` para aceitar. O Nexo abre uma sessão e registra o aceite.
6. Para devolver a tarefa, Lua chama `handoff_task` com `toAgent` igual ao valor de `handoffFrom`. O histórico distingue a devolução de uma nova delegação.

Exemplo de argumentos para `handoff_task`, com identificadores e conteúdo ilustrativos.

```json
{
  "taskId": "07ce9ad5-4145-47a7-a70e-90ab6ebb3abc",
  "version": 4,
  "agent": "Vega",
  "toAgent": "Lua",
  "handoff": "Migração aplicada no banco de teste. O teste de importação passou. Revise o tratamento de linhas vazias antes de concluir."
}
```

Exemplo de `accept_handoff` depois de consultar a versão atual.

```json
{
  "taskId": "07ce9ad5-4145-47a7-a70e-90ab6ebb3abc",
  "version": 5,
  "agent": "Lua"
}
```

O Nexo organiza a passagem de contexto. A transferência não abre o Claude, executa um modelo ou consome créditos da API do provedor por conta própria.

## Quando usar cada ferramenta

| Necessidade                          | Ferramenta                                                                                                                                                                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retomar com pouco contexto           | `get_brief` seleciona uma tarefa. Retorna versão, agente em execução, próximo item do checklist e até 800 caracteres de contexto. Se houver um resumo salvo, ele tem preferência sobre a descrição. `truncated` sinaliza um corte. |
| Ler uma tarefa específica            | Acrescente `taskId` a `get_brief`. Use `get_task` para ler notas, ações, sessões e textos completos.                                                                                                                               |
| Consultar toda a fila                | `get_context` reúne o quadro, a tarefa atual e a próxima elegível. Na seleção automática, uma transferência pendente aparece em `next`.                                                                                            |
| Retomar na ordem do quadro           | `claim_next` prioriza o trabalho em andamento do agente, depois suas transferências pendentes e, por fim, tarefas elegíveis da fila. Também registra o aceite quando seleciona uma transferência.                                  |
| Aceitar uma transferência específica | `accept_handoff` exige o nome de destino e a versão atual. Entre dois pedidos simultâneos, só um adquire a execução.                                                                                                               |
| Apenas sair da sessão                | `release_session` libera a execução desta conexão e mantém o responsável. O cronômetro manual continua até ser pausado.                                                                                                            |
| Descobrir quem detém uma execução    | `list_sessions` mostra as execuções e o estado `active`. Use `replaceSessionId` em `claim_next` somente para uma substituição intencional da sessão do mesmo agente em um cliente pessoal.                                         |

Pelo MCP, `handoff_task`, `create_task` e `update_task` já respondem curto; em `claim_next` e `accept_handoff`, envie `compact: true` quando já tiver o contexto. A resposta curta traz apenas o identificador, número, versão, etapa, responsável e estado da transferência. Confira o identificador retornado por `claim_next`. A ordem da fila pode mudar entre a leitura e a reserva.

## Autoria, modelo e privacidade

Use `clientSessionId` apenas quando o cliente expuser o identificador da conversa. Em stdio, o Nexo também aceita `NEXO_CLIENT_SESSION_ID`, `CODEX_THREAD_ID` ou `CLAUDE_CODE_SESSION_ID`; nesse caso omita `clientSessionId`, porque um valor diferente na mesma conexão é recusado. O identificador interno da execução continua independente.

O campo opcional `model` recebe o identificador real informado pelo cliente. Em stdio, `NEXO_MODEL` define o padrão desse processo. Em uma conexão HTTP, informe o modelo na chamada. Na ausência de novo valor, o registro usa o último modelo declarado naquela execução, se houver. Ao trocar de modelo, envie o novo valor na próxima ação. Eventos antigos mantêm o modelo registrado no momento de cada ação. O Nexo não tenta descobrir o modelo pelo nome do provedor.

O histórico registra o nome, a sessão, os campos alterados e a origem e o destino das transferências. Os nomes e IDs informados por clientes pessoais são declaratórios. Nos convites de agente, a identidade do convite prevalece sobre o nome enviado. O histórico e os resumos ficam visíveis a quem tiver acesso ao projeto. Evite incluir segredos, credenciais ou conversas privadas.

## Recuperação e bloqueios

- Se uma sessão estiver ativa, transfira pela própria sessão. Se quiser usar o aplicativo, execute `release_session` primeiro. Se a conexão cair, a reserva expira após 75 segundos sem renovação.
- O aplicativo pode encaminhar trabalho sem sessão ativa. A ação fica em nome da pessoa que solicitou a transferência e o agente de origem aparece em separado.
- Em caso de conflito de versão, releia a tarefa e confira o novo responsável antes de agir. Durante o aceite pendente, as edições de trabalho e o cronômetro via MCP aguardam o destino aceitar.
- Projetos bloqueados ou arquivados impedem alterações. A administração MCP pessoal precisa estar habilitada para usar `update_project` com `archived` e `version`. Arquivar encerra sessões e pausa cronômetros. Desarquivar permite retomar o trabalho por uma nova sessão.
