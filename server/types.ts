import type { SessionUsage } from './usage.js'
export const stages = ['todo', 'doing', 'review', 'done'] as const
export type Stage = (typeof stages)[number]
export type Priority = 'urgent' | 'high' | 'medium' | 'low'
export const providers = [
  'Codex',
  'Claude',
  'Gemini',
  'Antigravity',
  'Grokbot',
  'Grok',
  'Cursor',
  'Copilot',
  'Outro',
] as const
export type Provider = (typeof providers)[number]
export type Agent = { id: string; projectId: string; name: string; provider: string }
export type Rule = { id: string; projectId: string; body: string; author: string; createdAt: string }
export type Session = {
  id: string
  processId: string
  taskId: string
  agent: string
  client: string
  model?: string | null
  externalId: string | null
  environment?: string | null
  /** Provedor do modelo, quando o agente o declarou. */
  provider?: string | null
  /** Tokens e custo estimado, quando o cliente informou. */
  usage?: SessionUsage | null
  startedAt: string
  lastSeenAt: string
  endedAt: string | null
  active: boolean
}
export type Step = { title: string; done: boolean }
export type Column = { id: string; name: string; status: Stage; color: string }
export const defaultColumns: Column[] = [
  { id: 'todo', name: 'A fazer', status: 'todo', color: '#9ca3af' },
  { id: 'doing', name: 'Em andamento', status: 'doing', color: '#f5b82e' },
  { id: 'review', name: 'Em revisão', status: 'review', color: '#9a80ef' },
  { id: 'done', name: 'Concluído', status: 'done', color: '#39b984' },
]
export type TaskTemplate = {
  name: string
  title: string
  description: string
  steps: string[]
  labels: string[]
  priority: 'urgent' | 'high' | 'medium' | 'low'
}
export type Project = {
  pauseOnReview?: boolean
  archived: boolean
  version: number
  locked: boolean
  deletedAt: string | null
  columns: Column[]
  allowedAgents: string[]
  allowedProviders: string[]
  labelColors: Record<string, string>
  templates?: TaskTemplate[]
  id: string
  name: string
  key: string
  description: string
  repo: string | null
  color: string
  /** Nome de um ícone do app ou um emoji; null usa o ícone padrão. */
  icon?: string | null
  createdAt: string
  updatedAt: string
}
export type Trash = { projects: Project[]; tasks: Task[] }
export type Task = {
  columnId: string | null
  locked: boolean
  deletedAt: string | null
  dependsOn: string[]
  interventionMemberId?: string | null
  requestId?: string | null
  intervention: string | null
  timerStartedAt: string | null
  elapsedSeconds: number
  lastAgent: string | null
  id: string
  projectId: string
  number: number
  title: string
  description: string
  status: Stage
  priority: Priority
  labels: string[]
  assignee: string | null
  position: number
  version: number
  handoff: string
  handoffFrom?: string | null
  handoffPending?: boolean
  dueDate: string | null
  githubHash: string | null
  githubIssue: number | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  /** Responsável no momento da conclusão: quem recebe o crédito da entrega. */
  completedBy?: string | null
  reopenCount?: number
  createdBy: string
  createdSessionId: string | null
  startedSessionId: string | null
  color: string | null
  steps: Step[]
}
export type Note = {
  id: string
  taskId: string
  author: string
  kind: 'comment' | 'analysis'
  body: string
  githubCommentId: number | null
  createdAt: string
}
export type Activity = {
  id: string
  projectId: string
  taskId: string | null
  actor: string
  action: string
  sessionId?: string | null
  previousHandoff?: string | null
  eventKind?:
    | 'handoff'
    | 'accept'
    | 'return'
    | 'claim'
    | 'resume'
    | 'release'
    | 'create'
    | 'update'
    | 'note'
    | 'timer'
    | 'assign'
    | 'request'
    | 'resolve'
    | 'trash'
    | 'restore'
    | 'purge'
    | null
  /** Preenchidos quando o evento muda a fase da tarefa. */
  fromStatus?: Stage | null
  toStatus?: Stage | null
  fromAgent?: string | null
  toAgent?: string | null
  model?: string | null
  changes?: string[]
  summary?: string | null
  createdAt: string
}
export type DetailTab = 'notes' | 'sessions' | 'history'
export type DetailCursor = { at: string; id: string }
export type DetailPage = {
  items: (Session | Activity | Note)[]
  sessions: Session[]
  next: DetailCursor | null
}
export const memoryKinds = ['decision', 'context', 'howto', 'reference'] as const
export type MemoryKind = (typeof memoryKinds)[number]
/** Nota duradoura do projeto. O slug é o nome usado em ligações [[slug]]. */
export type Memory = {
  id: string
  projectId: string
  slug: string
  kind: MemoryKind
  title: string
  summary: string
  body: string
  author: string
  /** Tarefa que deu origem à nota. */
  taskId: string | null
  version: number
  createdAt: string
  updatedAt: string
}
export type MemoryHit = Pick<
  Memory,
  'slug' | 'kind' | 'title' | 'summary' | 'author' | 'version' | 'updatedAt'
> & { snippet: string | null }
export type MemoryDetail = Memory & {
  taskKey: string | null
  /** title nulo: a ligação aponta para uma nota que ainda não existe. */
  links: { slug: string; title: string | null }[]
  backlinks: { slug: string; title: string }[]
  versions: { version: number; author: string; createdAt: string }[]
  /** Presente quando o conteúdo é o de uma versão anterior. */
  revision?: number
}
export type MemoryIndex = { total: number; items: Pick<Memory, 'slug' | 'kind' | 'title' | 'summary'>[] }
export type ImportSource = { id: string; label: string; files: number; suggested: boolean }
export type ImportItem = Pick<Memory, 'title' | 'summary' | 'kind'> & {
  file: string
  state: 'new' | 'changed' | 'same' | 'blocked'
  problem?: string
  sensitive: boolean
}
export type Snapshot = {
  noteCounts?: Record<string, number>
  recipients?: import('./attention.js').Recipient[]
  desktopId?: string
  projects: Project[]
  tasks: Task[]
  notes: Note[]
  activity: Activity[]
  agents?: Agent[]
  sessions?: Session[]
  rules?: Rule[]
}
export type CreateProject = Pick<Project, 'name' | 'key'> &
  Partial<
    Pick<
      Project,
      | 'pauseOnReview'
      | 'description'
      | 'repo'
      | 'color'
      | 'icon'
      | 'columns'
      | 'allowedAgents'
      | 'allowedProviders'
      | 'labelColors'
    >
  > & { actor?: string }
export type UpdateProject = Partial<Omit<CreateProject, 'key'>> & {
  projectId: string
  version?: number
  archived?: boolean
  locked?: boolean
  templates?: TaskTemplate[]
}
export type CreateTask = Pick<Task, 'projectId' | 'title'> &
  Partial<
    Pick<
      Task,
      | 'columnId'
      | 'dependsOn'
      | 'intervention'
      | 'interventionMemberId'
      | 'description'
      | 'status'
      | 'priority'
      | 'labels'
      | 'steps'
      | 'color'
      | 'assignee'
      | 'handoff'
      | 'dueDate'
      | 'githubHash'
      | 'githubIssue'
    >
  > & { actor?: string; completeSteps?: boolean }
export type UpdateTask = Partial<Omit<CreateTask, 'projectId'>> & {
  taskId: string
  version: number
  beforeId?: string | null
  locked?: boolean
  stepOps?: { index: number; done: boolean }[]
}
export type AddNote = Pick<Note, 'taskId' | 'author' | 'body'> &
  Partial<Pick<Note, 'kind' | 'githubCommentId'>>
export interface Storage {
  migrate(): Promise<void>
  withGithubLock<T>(projectId: string, fn: () => Promise<T>): Promise<T>
  snapshot(): Promise<Snapshot>
  createProject(input: CreateProject): Promise<Project>
  updateProject(input: UpdateProject): Promise<Project>
  createTask(
    input: CreateTask,
    creationId?: string,
    origin?: { createdAt?: string; completedAt?: string },
  ): Promise<Task>
  updateTask(input: UpdateTask): Promise<Task>
  addNote(input: AddNote): Promise<Note>
  linkNote(input: { noteId: string; githubCommentId: number; body?: string }): Promise<Note>
  claimNext(input: { projectId: string; agent: string; replaceSessionId?: string }): Promise<Task | null>
  context(input: { projectId: string; agent?: string; taskId?: string }): Promise<unknown>
  metrics(input: { projectId: string; timeZone?: string; days?: number }): Promise<unknown>
}
