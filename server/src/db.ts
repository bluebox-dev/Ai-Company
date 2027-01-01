import pg from 'pg'
import { config } from './config.ts'

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 })

export async function q<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool.query<T>(text, params as any[])
  return r.rows
}
export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(text, params))[0]
}
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await fn(c)
    await c.query('COMMIT')
    return r
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/** Ordered, append-only migrations. Never edit one that has shipped: add a new entry. */
const MIGRATIONS: string[] = [
  `
  CREATE EXTENSION IF NOT EXISTS pgcrypto;

  CREATE TABLE groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE,
    description text NOT NULL DEFAULT '',
    monthly_token_quota bigint NOT NULL DEFAULT 1000000,
    cpu_limit numeric NOT NULL DEFAULT 2,
    memory_mb integer NOT NULL DEFAULT 4096,
    allowed_models text[] NOT NULL DEFAULT '{}',
    tools jsonb NOT NULL DEFAULT '{}',
    presets text[] NOT NULL DEFAULT '{chat,standard}',
    instructions text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL UNIQUE,
    email text UNIQUE,
    display_name text NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('owner','admin','auditor','member')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
    group_id uuid REFERENCES groups(id) ON DELETE SET NULL,
    quota_override bigint,
    channel text NOT NULL DEFAULT 'stable' CHECK (channel IN ('stable','canary')),
    totp_secret_enc text,
    totp_enabled boolean NOT NULL DEFAULT false,
    totp_last_counter bigint,
    must_change_password boolean NOT NULL DEFAULT true,
    failed_logins integer NOT NULL DEFAULT 0,
    locked_until timestamptz,
    consent_terms_at timestamptz,
    consent_training_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_login_at timestamptz,
    last_active_at timestamptz
  );

  CREATE TABLE sessions (
    id_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plane text NOT NULL CHECK (plane IN ('user','admin')),
    stage text NOT NULL CHECK (stage IN ('mfa','enroll','full')),
    csrf text NOT NULL,
    ip text,
    user_agent text,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE workspaces (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    container_name text NOT NULL UNIQUE,
    volume_name text NOT NULL UNIQUE,
    image text,
    gateway_secret_enc text NOT NULL,
    llm_token_hash text NOT NULL UNIQUE,
    llm_token_enc text NOT NULL,
    state text NOT NULL DEFAULT 'new',
    last_error text,
    started_at timestamptz,
    last_active_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE providers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    base_url text NOT NULL,
    api_key_enc text,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE models (
    id text PRIMARY KEY,
    provider_id uuid NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    display_name text NOT NULL,
    note text NOT NULL DEFAULT '',
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE usage_events (
    id bigserial PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    model text NOT NULL,
    path text NOT NULL,
    input_tokens bigint NOT NULL DEFAULT 0,
    output_tokens bigint NOT NULL DEFAULT 0,
    cache_tokens bigint NOT NULL DEFAULT 0,
    status integer NOT NULL,
    duration_ms integer NOT NULL,
    at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX usage_user_at ON usage_events(user_id, at);
  CREATE INDEX usage_at ON usage_events(at);

  CREATE TABLE settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE TABLE audit_log (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid,
    actor_name text NOT NULL,
    actor_role text,
    action text NOT NULL,
    target_type text,
    target_id text,
    target_name text,
    reason text,
    exposed text NOT NULL DEFAULT 'none' CHECK (exposed IN ('none','metadata','content','secret')),
    outcome text NOT NULL DEFAULT 'ok',
    detail jsonb NOT NULL DEFAULT '{}',
    ip text
  );
  CREATE INDEX audit_at ON audit_log(at DESC);
  CREATE INDEX audit_action ON audit_log(action);
  CREATE INDEX audit_actor ON audit_log(actor_id);

  -- Audit records are append-only: updates are refused; deletes only by the retention job.
  CREATE FUNCTION audit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'audit_log is append-only'; END IF;
    IF TG_OP = 'DELETE' AND current_setting('dsh.audit_prune', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'audit_log rows are removed only by retention';
    END IF;
    RETURN OLD;
  END $$;
  CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_guard();

  CREATE TABLE data_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    user_name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('delete','export')),
    note text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','rejected')),
    created_at timestamptz NOT NULL DEFAULT now(),
    handled_by text,
    handled_at timestamptz
  );

  CREATE TABLE datasets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ready','failed','approved')),
    sessions integer NOT NULL DEFAULT 0,
    users integer NOT NULL DEFAULT 0,
    redactions integer NOT NULL DEFAULT 0,
    bytes bigint NOT NULL DEFAULT 0,
    file_path text,
    error text,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
  );

  CREATE TABLE feedback (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    user_name text NOT NULL,
    category text NOT NULL,
    message text NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','closed')),
    priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
    assignee text,
    admin_note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  `,
  // 2: one-time links that let a person set their own password (new accounts and resets).
  `
  CREATE TABLE invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    purpose text NOT NULL CHECK (purpose IN ('setup','reset')),
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    revoked_at timestamptz
  );
  CREATE INDEX invites_user ON invites(user_id);
  -- NULL means the person has not chosen a password yet; sign-in with a password is impossible.
  ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
  `,
  // 3: an administrator can run their own workspace as a member of a group, to test that group's policy.
  `
  ALTER TABLE users ADD COLUMN preview_group_id uuid REFERENCES groups(id) ON DELETE SET NULL;
  `,
  // 4: a provider may use a private certificate authority; its API root is the Anthropic-compatible root.
  `
  ALTER TABLE providers ADD COLUMN ca_pem text;
  UPDATE providers SET base_url = rtrim(base_url, '/') || '/anthropic'
   WHERE base_url ~* '^https://api\.deepseek\.com/?$';
  `,
  // 5: optional dsh plugin bundles an administrator turned on for a group.
  `
  ALTER TABLE groups ADD COLUMN plugins text[] NOT NULL DEFAULT '{}';
  `,
  // 6: per-group values for dsh's built-in plugin settings (subagent limits, shell limits, parallel tool calls).
  `
  ALTER TABLE groups ADD COLUMN plugin_settings jsonb NOT NULL DEFAULT '{}';
  `,
  // 7: usernames and emails are unique regardless of case (sign-in matches them case-insensitively).
  `
  CREATE UNIQUE INDEX users_username_lower ON users (lower(username));
  CREATE UNIQUE INDEX users_email_lower ON users (lower(email)) WHERE email IS NOT NULL;
  `,
  // 8: skills, AI teammates (templates, hired agents), always-on tasks and their runs.
  `
  CREATE TABLE departments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE,
    description text NOT NULL DEFAULT '',
    color text NOT NULL DEFAULT 'blue',
    sort integer NOT NULL DEFAULT 100
  );

  -- scope 'org': the organisation's library. scope 'personal': one person's own skill.
  CREATE TABLE skills (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    description text NOT NULL,
    category text NOT NULL DEFAULT 'General',
    scope text NOT NULL CHECK (scope IN ('org','personal')),
    owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('pending','approved','rejected','archived')),
    version integer NOT NULL DEFAULT 1,
    risk text NOT NULL DEFAULT 'none',
    source jsonb NOT NULL DEFAULT '{}',
    default_on boolean NOT NULL DEFAULT false,
    group_ids uuid[] NOT NULL DEFAULT '{}',
    review_note text NOT NULL DEFAULT '',
    reviewed_by text,
    reviewed_at timestamptz,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((scope = 'personal') = (owner_id IS NOT NULL))
  );
  CREATE UNIQUE INDEX skills_org_name ON skills (name) WHERE scope = 'org' AND status <> 'archived';
  CREATE UNIQUE INDEX skills_personal_name ON skills (owner_id, name) WHERE scope = 'personal';
  -- Versions are immutable: what was reviewed is exactly what workspaces receive.
  CREATE TABLE skill_versions (
    skill_id uuid NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    version integer NOT NULL,
    hash text NOT NULL,
    files jsonb NOT NULL,
    file_count integer NOT NULL,
    size_bytes integer NOT NULL,
    scan jsonb NOT NULL,
    audits jsonb NOT NULL DEFAULT '[]',
    source jsonb NOT NULL DEFAULT '{}',
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (skill_id, version)
  );
  -- A person's own choice about a library skill; without a row, default_on decides.
  CREATE TABLE user_skills (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    skill_id uuid NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    enabled boolean NOT NULL,
    PRIMARY KEY (user_id, skill_id)
  );

  CREATE TABLE agent_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE,
    role text NOT NULL,
    department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
    reports_to uuid REFERENCES agent_templates(id) ON DELETE SET NULL,
    summary text NOT NULL DEFAULT '',
    instructions text NOT NULL DEFAULT '',
    avatar jsonb NOT NULL DEFAULT '{}',
    skill_ids uuid[] NOT NULL DEFAULT '{}',
    tools jsonb NOT NULL DEFAULT '{}',
    model text NOT NULL DEFAULT '',
    effort text NOT NULL DEFAULT '',
    autonomy text NOT NULL DEFAULT 'autonomous' CHECK (autonomy IN ('read-only','ask','autonomous')),
    suggested jsonb NOT NULL DEFAULT '[]',
    group_ids uuid[] NOT NULL DEFAULT '{}',
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
    version integer NOT NULL DEFAULT 1,
    sort integer NOT NULL DEFAULT 100,
    updated_by text NOT NULL DEFAULT 'system',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE agent_template_versions (
    template_id uuid NOT NULL REFERENCES agent_templates(id) ON DELETE CASCADE,
    version integer NOT NULL,
    snapshot jsonb NOT NULL,
    note text NOT NULL DEFAULT '',
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (template_id, version)
  );

  -- A teammate someone took on. It lives in that person's workspace.
  CREATE TABLE agents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    template_id uuid NOT NULL REFERENCES agent_templates(id) ON DELETE RESTRICT,
    name text NOT NULL,
    folder text NOT NULL,
    notes text NOT NULL DEFAULT '',
    extra_skill_ids uuid[] NOT NULL DEFAULT '{}',
    avatar jsonb NOT NULL DEFAULT '{}',
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','retired')),
    -- Set when an administrator paused it: only an administrator can resume it then.
    locked boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    retired_at timestamptz,
    UNIQUE (user_id, folder)
  );
  CREATE INDEX agents_user ON agents(user_id, status);
  CREATE TABLE agent_memory (
    id bigserial PRIMARY KEY,
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    text text NOT NULL,
    source text NOT NULL CHECK (source IN ('run','person','restore')),
    run_id uuid,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX agent_memory_agent ON agent_memory(agent_id, id DESC);

  CREATE TABLE agent_tasks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    prompt text NOT NULL,
    trigger text NOT NULL CHECK (trigger IN ('schedule','webhook')),
    cron text,
    timezone text NOT NULL DEFAULT 'UTC',
    hook_token_hash text UNIQUE,
    max_runs integer,
    run_count integer NOT NULL DEFAULT 0,
    end_at timestamptz,
    max_minutes integer NOT NULL DEFAULT 30,
    max_tokens bigint NOT NULL DEFAULT 300000,
    enabled boolean NOT NULL DEFAULT true,
    stopped_reason text NOT NULL DEFAULT '',
    failures integer NOT NULL DEFAULT 0,
    next_run_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX agent_tasks_due ON agent_tasks(next_run_at) WHERE enabled;
  CREATE TABLE agent_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id uuid REFERENCES agent_tasks(id) ON DELETE SET NULL,
    trigger text NOT NULL CHECK (trigger IN ('schedule','webhook','manual')),
    title text NOT NULL,
    prompt text NOT NULL,
    payload text,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','starting','running','needs_input','succeeded','failed','cancelled','skipped')),
    needs text NOT NULL DEFAULT '',
    session_id text,
    result text NOT NULL DEFAULT '',
    error text NOT NULL DEFAULT '',
    steps integer NOT NULL DEFAULT 0,
    tool_calls integer NOT NULL DEFAULT 0,
    input_tokens bigint NOT NULL DEFAULT 0,
    output_tokens bigint NOT NULL DEFAULT 0,
    max_tokens bigint NOT NULL,
    max_minutes integer NOT NULL,
    files jsonb NOT NULL DEFAULT '[]',
    review text CHECK (review IN ('accepted','rejected')),
    review_note text NOT NULL DEFAULT '',
    queued_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    waiting_since timestamptz,
    finished_at timestamptz
  );
  CREATE INDEX agent_runs_user ON agent_runs(user_id, queued_at DESC);
  CREATE INDEX agent_runs_agent ON agent_runs(agent_id, queued_at DESC);
  CREATE INDEX agent_runs_open ON agent_runs(status) WHERE status IN ('queued','starting','running','needs_input');
  CREATE INDEX agent_runs_session ON agent_runs(session_id);

  ALTER TABLE groups ADD COLUMN agent_policy jsonb NOT NULL DEFAULT '{}';
  ALTER TABLE usage_events ADD COLUMN session_id text, ADD COLUMN agent_id uuid;
  CREATE INDEX usage_agent_at ON usage_events(agent_id, at) WHERE agent_id IS NOT NULL;
  `,
  // 9: "today" in a run means the day where its person is.
  `ALTER TABLE agent_runs ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';`,
  // 10: a computer for every teammate, projects for several teammates, skills every teammate has,
  // and which models can look at pictures.
  `
  ALTER TABLE models ADD COLUMN vision boolean NOT NULL DEFAULT false;
  UPDATE models SET vision = true WHERE id ~* '^claude-|^gemini|^gpt-(4o|4\\.1|5)|vision|-vl(-|$)|^deepseek-(flash|v4\\.1-flash)';

  -- foundation: every teammate has this skill, whatever its role.
  ALTER TABLE skills ADD COLUMN foundation boolean NOT NULL DEFAULT false;

  CREATE TABLE computers (
    agent_id uuid PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    container_name text NOT NULL UNIQUE,
    volume_name text NOT NULL UNIQUE,
    secret_enc text NOT NULL,
    state text NOT NULL DEFAULT 'off' CHECK (state IN ('off','starting','on','error')),
    last_error text NOT NULL DEFAULT '',
    control text NOT NULL DEFAULT 'agent' CHECK (control IN ('agent','person')),
    -- What the teammate asked its person to do at the computer, such as signing in.
    asks text NOT NULL DEFAULT '',
    -- Sites a teammate that asks first may always act on.
    sites text[] NOT NULL DEFAULT '{}',
    started_at timestamptz,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE computer_events (
    id bigserial PRIMARY KEY,
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    session_id text,
    who text NOT NULL CHECK (who IN ('agent','person','system')),
    action text NOT NULL,
    summary text NOT NULL,
    host text NOT NULL DEFAULT '',
    ok boolean NOT NULL DEFAULT true,
    at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX computer_events_agent ON computer_events(agent_id, id DESC);
  CREATE INDEX computer_events_at ON computer_events(at);
  -- A site someone's teammate needs and the organisation has not opened yet.
  CREATE TABLE site_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    host text NOT NULL,
    user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
    reason text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','rejected')),
    handled_by text,
    handled_at timestamptz,
    note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX site_requests_open ON site_requests(user_id, host) WHERE status = 'open';

  -- A goal several teammates reach together, led by one of them.
  CREATE TABLE projects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title text NOT NULL,
    goal text NOT NULL,
    lead_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    member_ids uuid[] NOT NULL,
    folder text NOT NULL,
    approve_plan boolean NOT NULL DEFAULT true,
    status text NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','plan_ready','working','reviewing','done','failed','cancelled')),
    plan text NOT NULL DEFAULT '',
    result text NOT NULL DEFAULT '',
    error text NOT NULL DEFAULT '',
    round integer NOT NULL DEFAULT 1,
    -- The run of the lead that is planning or reviewing now.
    run_id uuid,
    feedback text NOT NULL DEFAULT '',
    review text CHECK (review IN ('accepted','rejected')),
    timezone text NOT NULL DEFAULT 'UTC',
    max_minutes integer NOT NULL,
    max_tokens bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
  );
  CREATE INDEX projects_user ON projects(user_id, created_at DESC);
  CREATE TABLE project_steps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    key text NOT NULL,
    title text NOT NULL,
    instructions text NOT NULL,
    done_when text NOT NULL DEFAULT '',
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    depends_on text[] NOT NULL DEFAULT '{}',
    sort integer NOT NULL,
    status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','working','done','failed','skipped')),
    round integer NOT NULL DEFAULT 1,
    tries integer NOT NULL DEFAULT 0,
    run_id uuid,
    result text NOT NULL DEFAULT '',
    files jsonb NOT NULL DEFAULT '[]',
    -- The lead's verdict on the latest result.
    verdict text NOT NULL DEFAULT '',
    note text NOT NULL DEFAULT '',
    UNIQUE (project_id, key)
  );
  -- Who decided what and why, in order.
  CREATE TABLE project_log (
    id bigserial PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agent_id uuid,
    kind text NOT NULL,
    text text NOT NULL,
    step_key text,
    at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX project_log_project ON project_log(project_id, id);

  -- The conversation a person keeps with a teammate at its desk.
  ALTER TABLE agents ADD COLUMN chat_session_id text;

  ALTER TABLE agent_runs ADD COLUMN project_id uuid REFERENCES projects(id) ON DELETE CASCADE, ADD COLUMN step_id uuid REFERENCES project_steps(id) ON DELETE SET NULL;
  ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_trigger_check, ADD CONSTRAINT agent_runs_trigger_check CHECK (trigger IN ('schedule','webhook','manual','project'));
  CREATE INDEX agent_runs_project ON agent_runs(project_id) WHERE project_id IS NOT NULL;
  `,
  // 11: accepted rules, the guided tour, a way from the admin console into one's own workspace, pictures,
  // roles people make for themselves and their own team chart.
  `
  ALTER TABLE users ADD COLUMN terms_version integer, ADD COLUMN tours jsonb NOT NULL DEFAULT '{}';

  -- A pass from the admin console to the same person's workspace: works once, within a minute.
  CREATE TABLE handoffs (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_hash text NOT NULL REFERENCES sessions(id_hash) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );

  -- Pictures of teammates that people uploaded. Without an owner: for the roles of the organisation.
  CREATE TABLE pictures (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
    type text NOT NULL,
    data bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX pictures_owner ON pictures(owner_id);

  -- A role with an owner belongs to one person and is seen by nobody else.
  ALTER TABLE agent_templates ADD COLUMN owner_id uuid REFERENCES users(id) ON DELETE CASCADE;
  CREATE INDEX agent_templates_owner ON agent_templates(owner_id) WHERE owner_id IS NOT NULL;
  -- Checked at the end of the statement, so that deleting a person may take teammates and their roles together.
  ALTER TABLE agents DROP CONSTRAINT agents_template_id_fkey;
  ALTER TABLE agents ADD CONSTRAINT agents_template_id_fkey FOREIGN KEY (template_id) REFERENCES agent_templates(id);

  -- How a person arranged the team: departments, who sits where and who reports to whom.
  CREATE TABLE team_charts (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    layout jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  -- The organisation's own characters replace the first portraits.
  UPDATE agent_templates SET avatar = jsonb_build_object('character', m.c)
    FROM (VALUES ('ceo-representative','representative'),('chief-of-staff','chief'),('ux-researcher','researcher'),('ui-designer','designer'),('data-analyst','analyst'),('solutions-architect','architect'),
                 ('backend-engineer','backend'),('frontend-developer','frontend'),('ai-engineer','ai'),('qa-engineer','qa'),('devops-engineer','devops'),('security-engineer','security'),
                 ('content-operations','content'),('technical-writer','writer'),('developer-advocate','advocate'),('growth-marketer','growth'),('customer-success','success'),
                 ('agile-coach','agile'),('people-partner','people'),('workplace-ops','workplace'),('it-automation','automation')) AS m(slug, c)
   WHERE agent_templates.slug = m.slug;
  UPDATE agents SET avatar = '{}' WHERE NOT (avatar ? 'character' OR avatar ? 'picture');
  `,
  // 12: a run whose person gave no title shows none to administrators; the answer to a data request reaches its person.
  `
  ALTER TABLE agent_runs ADD COLUMN title_given boolean NOT NULL DEFAULT true;
  UPDATE agent_runs SET title_given = false WHERE trigger = 'manual' AND title = left(split_part(prompt, E'\\n', 1), length(title));
  ALTER TABLE data_requests ADD COLUMN answer text NOT NULL DEFAULT '';
  -- When the person's own automation tasks need the workspace awake again.
  ALTER TABLE workspaces ADD COLUMN wake_at timestamptz;
  `,
  // 13: websites for one computer, programs on computers, and chat rooms.
  `
  ALTER TABLE computers ADD COLUMN web text NOT NULL DEFAULT '', ADD COLUMN web_sites text[] NOT NULL DEFAULT '{}';
  CREATE TABLE programs (
    id text PRIMARY KEY, name text NOT NULL, description text NOT NULL DEFAULT '', command text NOT NULL, icon text NOT NULL DEFAULT '',
    size bigint NOT NULL DEFAULT 0, enabled boolean NOT NULL DEFAULT true, uploaded_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  );
  -- A room is one teammate, or the whole team ('company'). Without a speaker, the person wrote it.
  CREATE TABLE room_messages (
    id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, room text NOT NULL,
    agent_id uuid REFERENCES agents(id) ON DELETE CASCADE, to_agent uuid REFERENCES agents(id) ON DELETE SET NULL,
    kind text NOT NULL DEFAULT 'text', text text NOT NULL, ref text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX room_messages_room ON room_messages(user_id, room, id DESC);
  ALTER TABLE agents ADD COLUMN company_session_id text;
  ALTER TABLE team_charts ADD COLUMN lead_id uuid REFERENCES agents(id) ON DELETE SET NULL;
  `,
  // 14: connections to outside services, one person's own; the organisation's apps at Google, Microsoft and others.
  `
  CREATE TABLE connections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    service text NOT NULL, name text NOT NULL, title text NOT NULL, url text NOT NULL, auth text NOT NULL,
    secret_enc text, status text NOT NULL DEFAULT 'new', last_error text, account text, tool_count integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
  );
  CREATE TABLE connection_apps (provider text PRIMARY KEY, client_id text NOT NULL, secret_enc text, tenant text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now());
  ALTER TABLE agents ADD COLUMN connection_ids uuid[] NOT NULL DEFAULT '{}';
  -- Off by default; the Default group has it on, as the owner chose.
  UPDATE groups SET agent_policy = coalesce(agent_policy, '{}'::jsonb) || '{"allowConnections": true}'::jsonb WHERE name = 'Default';
  `,
  // 15: administrators choose which services people may connect, and may add their own.
  `
  CREATE TABLE connectors (
    id text PRIMARY KEY, title text NOT NULL, description text NOT NULL DEFAULT '', url text NOT NULL, auth text NOT NULL,
    app text, grp text NOT NULL DEFAULT '', enabled boolean NOT NULL DEFAULT false, custom boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  `,
  // 16: each service's logo, fetched once from its own website's icon.
  `
  CREATE TABLE connector_icons (id text PRIMARY KEY, png bytea, fetched_at timestamptz NOT NULL DEFAULT now());
  `,
  // 17: programs installed from the catalog keep their version.
  `
  ALTER TABLE programs ADD COLUMN version text NOT NULL DEFAULT '', ADD COLUMN catalog boolean NOT NULL DEFAULT false;
  `,
  // 18: voices on the organisation's voice server: made from a description, or cloned with the speaker's permission.
  `
  CREATE TABLE voices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('designed', 'cloned')),
    description text NOT NULL DEFAULT '',
    character text NOT NULL DEFAULT '',
    server_id text NOT NULL,
    speaker text NOT NULL DEFAULT '',
    created_by text NOT NULL DEFAULT 'system',
    created_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE agent_templates ADD COLUMN voice_id uuid REFERENCES voices(id) ON DELETE SET NULL;
  ALTER TABLE agents ADD COLUMN voice_id uuid REFERENCES voices(id) ON DELETE SET NULL;
  `,
]

export async function migrate(): Promise<void> {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
  const done = new Set((await q<{ version: number }>('SELECT version FROM schema_migrations')).map((r) => r.version))
  for (let i = 0; i < MIGRATIONS.length; i++) {
    if (done.has(i + 1)) continue
    await tx(async (c) => {
      await c.query(MIGRATIONS[i]!)
      await c.query('INSERT INTO schema_migrations(version) VALUES ($1)', [i + 1])
    })
    console.log(`migration ${i + 1} applied`)
  }
}
