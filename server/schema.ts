import { defaultColumns, providers } from './types.js'
const sqlProviders = providers.map((name) => `'${name.replaceAll("'", "''")}'`).join(',')
// PostgreSQL 13+. Use a transaction-level lock so MCP clients and the desktop
// process can bootstrap the same empty database concurrently.
export const schema = `
SELECT pg_advisory_xact_lock(hashtextextended('nexo:migrate', 0));

CREATE TABLE IF NOT EXISTS nexo_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key ~ '^[A-Z0-9]{2,8}$'),
  name text NOT NULL,
  description text NOT NULL,
  color text NOT NULL,
  repo text,
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS nexo_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number > 0),
  title text NOT NULL,
  description text NOT NULL,
  status text NOT NULL CHECK (status IN ('todo', 'doing', 'review', 'done')),
  priority text NOT NULL CHECK (priority IN ('urgent', 'high', 'medium', 'low')),
  labels text[] NOT NULL,
  assignee text,
  position integer NOT NULL CHECK (position >= 0),
  version integer NOT NULL DEFAULT 1,
  handoff text NOT NULL,
  "dueDate" date,
  "githubHash" text,
  "githubIssue" integer CHECK ("githubIssue" > 0),
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "startedAt" timestamptz,
  "completedAt" timestamptz,
  UNIQUE ("projectId", number),
  UNIQUE ("projectId", "githubIssue"),
  UNIQUE ("projectId", status, position) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((status = 'done') = ("completedAt" IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS nexo_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "taskId" uuid NOT NULL REFERENCES nexo_tasks(id) ON DELETE CASCADE,
  author text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('comment', 'analysis')),
  body text NOT NULL,
  "githubCommentId" bigint CHECK ("githubCommentId" IS NULL OR ("githubCommentId" > 0 AND kind = 'comment')),
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("taskId", "githubCommentId")
);

CREATE TABLE IF NOT EXISTS nexo_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  "taskId" uuid REFERENCES nexo_tasks(id) ON DELETE CASCADE,
  actor text NOT NULL,
  action text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS nexo_handoffs (
  "activityId" uuid PRIMARY KEY REFERENCES nexo_activity(id) ON DELETE CASCADE,
  body text NOT NULL
);
CREATE INDEX IF NOT EXISTS nexo_activity_task ON nexo_activity ("taskId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS nexo_activity_feed ON nexo_activity ("projectId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS nexo_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  provider text NOT NULL CHECK (provider IN (${sqlProviders})),
  UNIQUE ("projectId", name)
);

DO $brands$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='nexo_agents'::regclass
             AND conname='nexo_agents_provider_check' AND position('''Antigravity''' IN pg_get_constraintdef(oid))=0) THEN
    ALTER TABLE nexo_agents DROP CONSTRAINT nexo_agents_provider_check,
      ADD CONSTRAINT nexo_agents_provider_check CHECK (provider IN (${sqlProviders}));
  END IF;
END $brands$;

-- Each row records one session's involvement with a task. Only an active
-- execution owns a lease. Creating a backlog ticket does not acquire one.
CREATE TABLE IF NOT EXISTS nexo_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "processId" uuid NOT NULL,
  "taskId" uuid NOT NULL REFERENCES nexo_tasks(id) ON DELETE CASCADE,
  agent text NOT NULL,
  client text NOT NULL,
  "externalId" text,
  "startedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "lastSeenAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "endedAt" timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS nexo_running_task ON nexo_sessions ("taskId") WHERE "endedAt" IS NULL;
CREATE INDEX IF NOT EXISTS nexo_session_process ON nexo_sessions ("processId") WHERE "endedAt" IS NULL;
CREATE INDEX IF NOT EXISTS nexo_task_runs ON nexo_sessions ("taskId","lastSeenAt" DESC);

-- Migrate pre-0.2 boards just once. A missing historic author is kept
-- explicit rather than assigning old tickets to the current client.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='nexo_tasks'::regclass AND attname='steps' AND NOT attisdropped) THEN
    ALTER TABLE nexo_tasks
      ADD COLUMN color text CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
      ADD COLUMN steps jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps)='array'),
      ADD COLUMN "createdBy" text NOT NULL DEFAULT 'Não informado',
      ADD COLUMN "createdSessionId" uuid REFERENCES nexo_sessions(id) ON DELETE SET NULL,
      ADD COLUMN "startedSessionId" uuid REFERENCES nexo_sessions(id) ON DELETE SET NULL;
    ALTER TABLE nexo_activity ADD COLUMN "sessionId" uuid REFERENCES nexo_sessions(id) ON DELETE SET NULL;
    UPDATE nexo_tasks t SET "createdBy"=a.actor FROM (
      SELECT DISTINCT ON ("taskId") "taskId",actor FROM nexo_activity
      WHERE "taskId" IS NOT NULL AND action LIKE 'criou %' ORDER BY "taskId","createdAt"
    ) a WHERE a."taskId"=t.id;
    INSERT INTO nexo_agents ("projectId",name,provider)
      SELECT DISTINCT "projectId",assignee,
        CASE WHEN assignee IN (${sqlProviders}) THEN assignee ELSE 'Outro' END
      FROM nexo_tasks WHERE assignee IS NOT NULL ON CONFLICT DO NOTHING;
  END IF;
END $migration$;

-- One ordered lane per custom column. A deleted ticket retains its old
-- position but no longer participates in the deferred lane constraint.
DO $board$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='nexo_tasks'::regclass AND attname='deletedAt' AND NOT attisdropped) THEN
    ALTER TABLE nexo_projects
      ADD COLUMN version integer NOT NULL DEFAULT 1,
      ADD COLUMN locked boolean NOT NULL DEFAULT false,
      ADD COLUMN "deletedAt" timestamptz,
      ADD COLUMN columns jsonb NOT NULL DEFAULT '${JSON.stringify(defaultColumns)}'::jsonb,
      ADD COLUMN "allowedAgents" text[] NOT NULL DEFAULT '{}',
      ADD COLUMN "allowedProviders" text[] NOT NULL DEFAULT '{}',
      ADD COLUMN "labelColors" jsonb NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE nexo_tasks
      ADD COLUMN "columnId" text,
      ADD COLUMN locked boolean NOT NULL DEFAULT false,
      ADD COLUMN "deletedAt" timestamptz,
      ADD COLUMN "dependsOn" uuid[] NOT NULL DEFAULT '{}',
      ADD COLUMN intervention text,
      ADD COLUMN "timerStartedAt" timestamptz,
      ADD COLUMN "elapsedSeconds" double precision NOT NULL DEFAULT 0 CHECK ("elapsedSeconds" >= 0),
      ADD COLUMN "lastAgent" text;
    ALTER TABLE nexo_tasks
      DROP CONSTRAINT "nexo_tasks_projectId_status_position_key",
      ADD COLUMN "laneKey" text GENERATED ALWAYS AS
        (CASE WHEN "deletedAt" IS NULL THEN COALESCE("columnId",status) END) STORED,
      ADD CONSTRAINT nexo_lane_position UNIQUE ("projectId","laneKey",position) DEFERRABLE INITIALLY DEFERRED;
    UPDATE nexo_tasks t SET "lastAgent"=s.agent FROM (
      SELECT DISTINCT ON ("taskId") "taskId",agent FROM nexo_sessions ORDER BY "taskId","lastSeenAt" DESC
    ) s WHERE s."taskId"=t.id;
  END IF;
END $board$;

-- A pending handoff is an assignment, never an execution lease. Older
-- activity rows remain readable without guessing a model or an event type.
DO $handoff$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='nexo_tasks'::regclass AND attname='handoffPending' AND NOT attisdropped) THEN
    ALTER TABLE nexo_tasks
      ADD COLUMN "handoffFrom" text,
      ADD COLUMN "handoffPending" boolean NOT NULL DEFAULT false,
      ADD CONSTRAINT nexo_valid_handoff CHECK (NOT "handoffPending" OR
        (status='doing' AND "handoffFrom" IS NOT NULL AND assignee IS NOT NULL AND "handoffFrom"<>assignee));
    ALTER TABLE nexo_sessions ADD COLUMN model text;
    ALTER TABLE nexo_activity
      ADD COLUMN "eventKind" text,
      ADD COLUMN "fromAgent" text,
      ADD COLUMN "toAgent" text,
      ADD COLUMN model text,
      ADD COLUMN summary text,
      ADD COLUMN changes text[] NOT NULL DEFAULT '{}';
  END IF;
END $handoff$;
-- Onde o agente roda (Orca, T3 Code, terminal), separado do provedor. Sessões antigas ficam sem valor.
ALTER TABLE nexo_sessions ADD COLUMN IF NOT EXISTS environment text;
-- Ícone do projeto: nome de um ícone do app ou um emoji. Sem valor, vale o ícone padrão.
ALTER TABLE nexo_projects ADD COLUMN IF NOT EXISTS icon text;
-- Provedor do modelo declarado pelo agente em identify_session.
ALTER TABLE nexo_sessions ADD COLUMN IF NOT EXISTS provider text;
-- Tokens e custo estimado da execução, quando o cliente informa (hook de fim de sessão).
ALTER TABLE nexo_sessions ADD COLUMN IF NOT EXISTS usage jsonb;
DO $archive$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='nexo_projects'::regclass AND attname='archived' AND NOT attisdropped) THEN
    ALTER TABLE nexo_projects
      ADD COLUMN archived boolean NOT NULL DEFAULT false,
      ADD CONSTRAINT nexo_archive_locked CHECK (NOT archived OR locked);
  END IF;
END $archive$;
CREATE TABLE IF NOT EXISTS nexo_desktops(id uuid PRIMARY KEY, name text NOT NULL);
DO $attention$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='nexo_tasks'::regclass AND attname='interventionMemberId' AND NOT attisdropped) THEN
    ALTER TABLE nexo_tasks ADD COLUMN "interventionMemberId" uuid, ADD COLUMN "requestId" uuid;
    UPDATE nexo_tasks SET "requestId"=gen_random_uuid() WHERE intervention IS NOT NULL;
    -- Clientes stdio já conectados podem continuar enviando pedidos gerais no formato anterior.
    CREATE FUNCTION nexo_request_identity() RETURNS trigger LANGUAGE plpgsql AS $request$
    BEGIN
      IF NEW.intervention IS NULL THEN
        NEW."requestId" := NULL;
        NEW."interventionMemberId" := NULL;
      ELSIF TG_OP='INSERT' OR NEW.intervention IS DISTINCT FROM OLD.intervention
         OR NEW."interventionMemberId" IS DISTINCT FROM OLD."interventionMemberId" THEN
        NEW."requestId" := gen_random_uuid();
      END IF;
      RETURN NEW;
    END $request$;
    CREATE TRIGGER nexo_request_identity BEFORE INSERT OR UPDATE OF intervention,"interventionMemberId"
      ON nexo_tasks FOR EACH ROW EXECUTE FUNCTION nexo_request_identity();
    ALTER TABLE nexo_tasks ADD CONSTRAINT nexo_target_requires_request CHECK (
      (intervention IS NULL AND "interventionMemberId" IS NULL AND "requestId" IS NULL)
      OR (intervention IS NOT NULL AND "requestId" IS NOT NULL));
    ALTER TABLE nexo_projects ADD COLUMN "pauseOnReview" boolean NOT NULL DEFAULT false;
  END IF;
END $attention$;
CREATE INDEX IF NOT EXISTS nexo_note_page ON nexo_notes ("taskId","createdAt" DESC,id DESC);
CREATE INDEX IF NOT EXISTS nexo_run_page ON nexo_sessions ("taskId","startedAt" DESC,id DESC);
CREATE INDEX IF NOT EXISTS nexo_active_requests ON nexo_tasks ("interventionMemberId","updatedAt" DESC)
 WHERE intervention IS NOT NULL AND "deletedAt" IS NULL AND status<>'done';
CREATE INDEX IF NOT EXISTS nexo_dependencies ON nexo_tasks USING gin ("dependsOn");
CREATE TABLE IF NOT EXISTS nexo_task_sequences (
  "projectId" uuid PRIMARY KEY REFERENCES nexo_projects(id) ON DELETE CASCADE,
  last_number integer NOT NULL
);
-- Regras curtas do projeto, entregues a todo agente no brief. A ordem é a de inclusão.
CREATE TABLE IF NOT EXISTS nexo_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId" uuid NOT NULL REFERENCES nexo_projects(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 280),
  author text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS nexo_rules_project ON nexo_rules ("projectId","createdAt",id);
`
