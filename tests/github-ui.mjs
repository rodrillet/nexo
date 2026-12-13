// Execute no projeto com node tests/github-ui.mjs. Os dados são sintéticos e
// o navegador só recebe respostas locais, inclusive para a API simulada.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const { outputFiles } = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {Workspace} from './web/controls'
import {Stats,Timeline} from './web/insights'
import {GitLinks} from './web/github'
import {GitHubPanel} from './web/panels'
import {defaultColumns} from './server/types'
import './web/style.css'
import './web/workspace.css'
const ago=n=>new Date(Date.now()-n*86400000).toISOString()
const p={id:'p',key:'APP',name:'Projeto de teste',repo:'org/produto',columns:[...defaultColumns,{id:'next',name:'Planejado',status:'todo',color:'#9979f9'}]}
const tasks=Array.from({length:20},(_,i)=>({id:String(i),projectId:p.id,number:i+1,title:'Revisar integração '+i,status:defaultColumns[i%4].status,createdAt:ago(15-i%12),startedAt:ago(12-i%5),completedAt:i%4===3?ago(i%11):null,assignee:'Equipe '+i%3}))
const git=Array.from({length:33},(_,i)=>({id:String(i),taskId:'0',kind:['pr','commit','issue','comment'][i%4],createdAt:ago(i%12),author:'Equipe',title:'Atualização '+i,url:'https://github.com/org/produto/pull/'+(i+1),ref:'#'+(i+1)}))
const data=git.map((e,i)=>({id:e.id,projectId:p.id,taskId:e.taskId,actor:'GitHub',action:'vinculou PR '+e.ref+' em APP-1',createdAt:e.createdAt}))
async function run(op){
 if(op==='github_sync') return {added:3,updated:2}
 if(op==='github_pull') return {created:4,updated:3,comments:8,conflicts:[17,23]}
 throw new Error('Operação inesperada '+op)
}
function Test(){
 const [view,set]=React.useState('metrics')
 return <div className="app"><Workspace.Provider value={{git,actor:'Eu',agents:[],sessions:[],tasks}}>
   <main style={{padding:'0 18px',width:0}}>
    <div className="page-title">{['metrics','history','repo','task','empty'].map(v=><button key={v} className="btn" onClick={()=>set(v)}>{v}</button>)}</div>
    {view==='metrics'?<Stats tasks={tasks} p={p} open={id=>set('task')} fail={()=>{}}/>:view==='history'?<Timeline data={data} tasks={tasks} p={p} open={()=>set('task')}/>:view==='repo'?<GitHubPanel p={p} gh={{connected:true,login:'conta'}} run={run} close={()=>set('history')}/>:<section style={{overflow:'auto',width:'480px'}}><GitLinks t={tasks[0]} p={view==='empty'?{...p,repo:null}:p} run={async()=>true}/></section>}
   </main>
 </Workspace.Provider></div>
}
createRoot(document.getElementById('app')).render(<Test/>)
`,
  },
  bundle: true,
  outfile: 'memory.js',
  write: false,
  external: ['*.woff2'],
  define: { 'process.env.NODE_ENV': '"production"' },
})

const now = new Date().toISOString()
const checks = [{ name: 'Testes', source: 'checks', state: 'success' }]
const overview = {
  repo: 'org/produto',
  branch: 'main',
  sha: 'a'.repeat(40),
  alerts: { checks: [], workflows: 1, overdue: 0 },
  checks,
  warnings: [],
  workflows: [
    {
      id: 12,
      title: 'Testes',
      state: 'failure',
      createdAt: now,
      sha: 'b'.repeat(40),
      branch: 'main',
      seconds: 34,
      url: '#',
    },
  ],
  backlog: [
    { number: 1, title: 'Revisar integração', kind: 'pr', labels: ['bug'], url: '#', updatedAt: now },
  ],
  goals: [{ title: 'Semana', open: 3, done: 4, url: '#' }],
  releases: [],
}
const details = {
  head: 'refactor',
  base: 'main',
  sha: 'b'.repeat(40),
  commits: 1,
  files: 2,
  additions: 32,
  deletions: 25,
  requested: [],
  reviews: [{ name: 'teste', at: now, decision: 'APPROVED', url: '#', current: true }],
  checks,
  warnings: [],
}
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1156, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4000)
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'https://nexo.test') return route.abort()
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><body><div id="app"></div></body></html>',
      })
    for (const family of ['geist', 'geist-mono'])
      if (url.pathname === '/' + family + '.woff2')
        return route.fulfill({
          contentType: 'font/woff2',
          body: readFileSync(
            'node_modules/@fontsource-variable/' + family + '/files/' + family + '-latin-wght-normal.woff2',
          ),
        })
    if (url.pathname === '/github_overview' || url.pathname === '/github_reviews')
      return route.fulfill({ json: url.pathname === '/github_overview' ? overview : details })
    return route.abort()
  })
  await page.goto('https://nexo.test/')
  await page.addStyleTag({ content: outputFiles.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((f) => f.path.endsWith('.js')).text })
  const button = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const shot = async (name) => {
    if (process.env.NEXO_GH_SHOTS === '1')
      await page.screenshot({ path: '/private/tmp/nexo-gh-' + name + '.png' })
  }
  await page.locator('.in-activity-bars').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await shot('stats')
  await button('Por dia')
  await button('30 dias')
  await button('Por coluna')
  assert.equal(await page.locator('.in-key>div').count(), 5)
  await page.locator('.in-marks button').first().click()
  await page.locator('.in-activity-bars button').last().click()
  await page.locator('.in-changes .in-link').first().waitFor()
  for (const width of [780, 1024, 1920]) {
    await page.setViewportSize({ width, height: 700 })
    assert.equal(await page.locator('.insights').evaluate((e) => e.scrollWidth > e.clientWidth + 1), false)
  }
  await page.setViewportSize({ width: 1156, height: 900 })
  await button('history')
  assert.equal(await page.locator('.in-week button').count(), 7)
  await button('repo')
  await button('Actions')
  await page.getByText('Falhou', { exact: true }).waitFor()
  await button('Issues e PRs')
  await button('Revisões e verificações')
  await page.getByText('Aprovado', { exact: true }).waitFor()
  await shot('pr')
  await button('Marcos e versões')
  await page.getByText('Semana').waitFor()
  await button('Buscar eventos')
  await page.getByText('3 vínculos criados e 2 atualizados.').waitFor()
  await button('Importar do GitHub')
  await page.getByText(/4 novas issues, 3 atualizações e 8 comentários.*bloqueios.*#17, #23/).waitFor()
  await page.keyboard.press('Escape')
  await button('task')
  await button('Pull requests')
  await button('Revisões e verificações')
  await page.getByText('Aprovado', { exact: true }).waitFor()
  await button('empty')
  await page.getByText(/Vincule o repositório/).waitFor()
  assert.deepEqual(errors, [])
  console.log('Gráficos, filtros, PRs, Actions, marcos e projeto sem repositório validados.')
} finally {
  await browser.close()
}
