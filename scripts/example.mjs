import { sampleAgents } from './demo-data.mjs'
// Optional, explicitly marked example for a brand new installation. Only runs on an empty workspace.
import { database } from '../server/connection.ts'
const db = await database()
const client = await db.pool.connect()
const cards = [
  [
    'done',
    'Configurar ambiente de desenvolvimento',
    'Infra',
    'Codex',
    'medium',
    -12,
    'Fixar a versão do runtime e documentar os comandos de instalação.',
  ],
  [
    'done',
    'Definir tokens de cor e tipografia',
    'Design',
    'Claude',
    'low',
    -10,
    'Definir contrastes e escalas que funcionem com as duas aparências.',
  ],
  [
    'done',
    'Modelar tabelas de usuários e equipes',
    'Backend',
    'Codex',
    'high',
    -8,
    'Cada usuário pode participar de mais de uma equipe. Garanta unicidade por vínculo.',
  ],
  [
    'done',
    'Criar componentes de formulário',
    'Frontend',
    'Gemini',
    'medium',
    -6,
    'Incluir campos de texto, e-mail, senha e mensagens de validação.',
  ],
  [
    'review',
    'Revisar fluxo de autenticação OAuth',
    'Backend',
    'Claude',
    'high',
    1,
    'Verificar retorno ao app após o login, expiração da sessão e cancelamento.',
    'O fluxo principal passou. Falta testar o cancelamento na janela externa.',
  ],
  [
    'review',
    'Ajustar contraste no tema escuro',
    'Design',
    'Gemini',
    'medium',
    2,
    'Conferir foco, placeholders e textos secundários no tema escuro.',
    'Medições concluídas no desktop. Conferir o contraste dos campos desativados.',
  ],
  [
    'review',
    'Documentar endpoints da API',
    'Docs',
    'Codex',
    'low',
    4,
    'Publicar exemplos de consulta, paginação e tratamento de erros.',
    'Exemplos em revisão. Reproduzir em um ambiente limpo.',
  ],
  [
    'doing',
    'Implementar webhooks de pagamento',
    'Backend',
    'Codex',
    'high',
    2,
    'Atualizar o plano da equipe quando um pagamento for confirmado. Processar reentregas sem duplicar cobranças.',
    'O recebimento está pronto. Próximo passo: testar eventos fora de ordem e validar a idempotência.',
  ],
  [
    'doing',
    'Construir painel de uso da API',
    'Frontend',
    'Claude',
    'medium',
    3,
    'Mostrar volume, latência e taxa de erro por período no painel do cliente.',
    'Filtros prontos. Integrar a série temporal ao gráfico de volume.',
  ],
  [
    'doing',
    'Otimizar consultas do dashboard',
    'Performance',
    'Gemini',
    'high',
    5,
    'Reduzir leituras repetidas de histórico e comparar o tempo antes e depois.',
    'Mapeadas as consultas mais lentas. Medir a agregação diária.',
  ],
  [
    'todo',
    'Adicionar login com GitHub',
    'Frontend',
    'Claude',
    'high',
    4,
    'Oferecer entrada com GitHub no formulário de acesso. Tratar cancelamento e conta já vinculada.',
  ],
  [
    'todo',
    'Criar limites por plano na API',
    'Backend',
    'Codex',
    'medium',
    6,
    'Ler as cotas do plano ativo e avisar o usuário quando se aproximar do limite.',
  ],
  [
    'todo',
    'Redesenhar tela de onboarding',
    'Design',
    null,
    'medium',
    8,
    'Diminuir os passos até o primeiro projeto e permitir pular o convite da equipe.',
  ],
  [
    'todo',
    'Configurar pipeline de deploy',
    'Infra',
    null,
    'low',
    10,
    'Executar os testes antes da entrega e registrar a versão publicada.',
  ],
]
const notes = {
  2: ['Usar a escala de cinzas também nos estados de foco.'],
  4: ['Os campos agora anunciam o erro pelo leitor de tela.'],
  5: ['Validar a sessão de quem já entrou em outra aba.', 'Incluí a troca de conta no roteiro.'],
  7: ['Os exemplos já usam o mesmo formato de paginação.'],
  8: [
    'Eventos repetidos precisam usar o mesmo identificador.',
    'O provedor pode reenviar eventos por até três dias.',
    'Vou simular uma reentrega depois da confirmação.',
  ],
  9: ['O filtro por período deve ser compartilhado entre os gráficos.'],
  11: ['Também precisamos cobrir a primeira entrada.', 'Vou usar o mesmo retorno do provedor atual.'],
  13: ['O convite da equipe pode ser pulado.'],
}
try {
  await client.query('BEGIN')
  await client.query('LOCK TABLE nexo_projects IN EXCLUSIVE MODE')
  if ((await client.query('SELECT 1 FROM nexo_projects LIMIT 1')).rowCount)
    throw Error('O espaço já tem projetos.')
  const p = (
    await client.query(
      `INSERT INTO nexo_projects (name,key,description,color) VALUES ('Orbit Platform','ORB','Projeto de exemplo do Nexo. Use este quadro para experimentar o fluxo e crie um projeto para o seu repositório.','#9987ff') RETURNING id`,
    )
  ).rows[0].id
  let index = 0
  const positions = { todo: 0, doing: 0, review: 0, done: 0 }
  for (const [status, title, label, agent, priority, day, body, handoff] of cards) {
    const num = ++index
    const t = (
      await client.query(
        `INSERT INTO nexo_tasks ("projectId",number,title,description,status,priority,labels,assignee,position,handoff,"dueDate","startedAt","completedAt","createdAt","updatedAt")
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,current_date+$11::integer,CASE WHEN $5!='todo' THEN now()+(least($11::integer,0)-2)*interval '1 day' END,CASE WHEN $5='done' THEN now()+$11::integer*interval '1 day' END,now()-interval '15 days',now()+least($11::integer,0)*interval '1 day') RETURNING id`,
        [p, num, title, body, status, priority, [label], agent, positions[status]++, handoff || '', day],
      )
    ).rows[0].id
    await client.query(
      `INSERT INTO nexo_activity ("projectId","taskId",actor,action,"createdAt") VALUES ($1,$2,$3,$4,now()+least($5::integer,0)*interval '1 day'-$6::integer*interval '1 hour')`,
      [
        p,
        t,
        agent || 'Equipe',
        { done: 'concluiu', todo: 'planejou', review: 'enviou para revisão', doing: 'iniciou' }[status] +
          ' ORB-' +
          num,
        day,
        num,
      ],
    )
    for (const [i, note] of (notes[num] || []).entries())
      await client.query(
        `INSERT INTO nexo_notes ("taskId",author,kind,body,"createdAt") VALUES ($1,$2,$3,$4,now()+least($5::integer,0)*interval '1 day'-$6::integer*interval '1 hour')`,
        [
          t,
          i % 2 === 0 ? 'Claude' : 'Codex',
          i === 0 && [5, 8].includes(num) ? 'analysis' : 'comment',
          note,
          day,
          6 - i,
        ],
      )
  }
  await sampleAgents(client, p)
  await client.query("SELECT pg_notify('nexo_change',$1)", [p])
  await client.query('COMMIT')
  console.log('Exemplo Orbit pronto.')
} finally {
  await client.query('ROLLBACK').catch(() => {})
  client.release()
  await db.close()
}
