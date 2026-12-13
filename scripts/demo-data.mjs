// Only used for the editable example board. Never run as part of a normal migration.
export async function sampleAgents(client, projectId) {
  const names = { Claude: 'Luna', Codex: 'Atlas', Gemini: 'Íris', Grokbot: 'Otto' }
  for (const [provider, name] of Object.entries(names)) {
    await client.query(
      'INSERT INTO nexo_agents ("projectId",name,provider) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [projectId, name, provider],
    )
    await client.query(
      'UPDATE nexo_tasks SET assignee=$1,"createdBy"=$4 WHERE "projectId"=$2 AND assignee=$3 AND version=1',
      [name, projectId, provider, 'Equipe Orbit'],
    )
    await client.query('UPDATE nexo_activity SET actor=$1 WHERE "projectId"=$2 AND actor=$3', [
      name,
      projectId,
      provider,
    ])
    await client.query(
      'UPDATE nexo_notes n SET author=$1 FROM nexo_tasks t WHERE t.id=n."taskId" AND t."projectId"=$2 AND n.author=$3',
      [name, projectId, provider],
    )
  }
  await client.query(
    'UPDATE nexo_tasks SET assignee=$1,"createdBy"=$2 WHERE "projectId"=$3 AND number=14 AND version=1 AND assignee IS NULL',
    ['Otto', 'Equipe Orbit', projectId],
  )
  const steps = {
    8: ['Receber a confirmação', 'Verificar eventos duplicados', 'Simular reentregas'],
    9: ['Filtros por período', 'Série histórica', 'Estados de erro'],
    5: ['Autenticar', 'Testar retorno', 'Validar cancelamento'],
    11: ['Registrar provedor', 'Tratar cancelamento'],
    1: ['Documentar dependências', 'Validar em ambiente limpo'],
  }
  for (const [number, list] of Object.entries(steps)) {
    await client.query('UPDATE nexo_tasks SET steps=$1 WHERE "projectId"=$2 AND number=$3 AND version=1', [
      JSON.stringify(
        list.map((title, i) => ({ title, done: i < { 1: 2, 5: 2, 8: 2, 9: 1, 11: 0 }[number] })),
      ),
      projectId,
      number,
    ])
  }
}
