CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY,email text UNIQUE NOT NULL,name text NOT NULL,google_sub text UNIQUE,active boolean NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS memberships(user_id text REFERENCES users(id),project text NOT NULL,role text NOT NULL CHECK(role IN ('tester','lead')),PRIMARY KEY(user_id,project));
CREATE TABLE IF NOT EXISTS sessions(token text PRIMARY KEY,user_id text REFERENCES users(id),expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id bigserial PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,agent text NOT NULL,role text NOT NULL,body text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS runs(id uuid PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,agent text NOT NULL,request jsonb NOT NULL,state text NOT NULL DEFAULT 'queued',reason text,request_key text NOT NULL,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),UNIQUE(user_id,request_key));
CREATE TABLE IF NOT EXISTS events(id bigserial PRIMARY KEY,run_id uuid REFERENCES runs(id),body jsonb NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS sources(id text NOT NULL,project text NOT NULL,user_id text REFERENCES users(id),title text NOT NULL,body text NOT NULL,revision text NOT NULL,embedding vector(384),updated_at timestamptz DEFAULT now(),PRIMARY KEY(user_id,project,id));
CREATE TABLE IF NOT EXISTS audit(id bigserial PRIMARY KEY,user_id text,action text NOT NULL,subject text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS cases(id uuid PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,source_id text NOT NULL,title text NOT NULL,revision integer NOT NULL DEFAULT 1,functional_hash text NOT NULL,steps jsonb NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS attempts(id uuid PRIMARY KEY,case_id uuid REFERENCES cases(id),functional_hash text NOT NULL,verdict text NOT NULL,steps jsonb NOT NULL,environment text NOT NULL,build text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS approvals(id uuid PRIMARY KEY,run_id uuid REFERENCES runs(id),user_id text REFERENCES users(id),revision text NOT NULL,decision text CHECK(decision IN ('approved','rejected')),created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS browser_executions(
 id uuid PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,
 case_id uuid REFERENCES cases(id),snapshot jsonb NOT NULL,target text NOT NULL,
 environment text NOT NULL,build text NOT NULL,state text NOT NULL DEFAULT 'queued_plan',
 plan jsonb,results jsonb NOT NULL DEFAULT '[]',verdict text,reason text,
 request_key uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,request_key)
);
CREATE INDEX IF NOT EXISTS browser_execution_queue ON browser_executions(state,created_at);
CREATE TABLE IF NOT EXISTS automation_jobs(
 id uuid PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,
 execution_id uuid REFERENCES browser_executions(id),case_id uuid REFERENCES cases(id),
 category text NOT NULL,state text NOT NULL DEFAULT 'queued',request_key uuid NOT NULL,
 snapshot jsonb NOT NULL,recommendation jsonb,manifest jsonb,files jsonb,branch text,base_commit text,
 validation jsonb,commit_sha text,remote_url text,branch_url text,reason text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,request_key)
);
CREATE INDEX IF NOT EXISTS automation_queue ON automation_jobs(state,created_at);
CREATE TABLE IF NOT EXISTS automation_repositories(
 user_id text REFERENCES users(id),project text NOT NULL,local_path text NOT NULL,base_branch text NOT NULL DEFAULT 'main',remote_url text,
 PRIMARY KEY(user_id,project)
);
ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS repository jsonb;
CREATE TABLE IF NOT EXISTS regression_configs(
 user_id text REFERENCES users(id),project text NOT NULL,config jsonb NOT NULL,PRIMARY KEY(user_id,project)
);
CREATE TABLE IF NOT EXISTS regression_runs(
 id uuid PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,request_key uuid NOT NULL,
 config jsonb NOT NULL,request jsonb NOT NULL,state text NOT NULL DEFAULT 'queued',reason text,
 branch text,base_sha text,merge_sha text,head_sha text,inventory jsonb NOT NULL DEFAULT '[]',summary jsonb NOT NULL DEFAULT '{}',verdict text,
 analysis text,analysis_state text NOT NULL DEFAULT 'pending',last_monitor_at timestamptz,next_monitor_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,request_key)
);
CREATE TABLE IF NOT EXISTS regression_attempts(
 id uuid PRIMARY KEY,run_id uuid REFERENCES regression_runs(id),ordinal integer NOT NULL,kind text NOT NULL,state text NOT NULL DEFAULT 'running',selection jsonb NOT NULL DEFAULT '[]',results jsonb NOT NULL DEFAULT '[]',errors jsonb NOT NULL DEFAULT '[]',exit_code integer,
 started_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,UNIQUE(run_id,ordinal)
);
CREATE TABLE IF NOT EXISTS regression_events(id bigserial PRIMARY KEY,run_id uuid REFERENCES regression_runs(id),kind text NOT NULL,body jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS regression_queue ON regression_runs(state,created_at);
CREATE TABLE IF NOT EXISTS mobile_configs(
 user_id text REFERENCES users(id),project text NOT NULL,config jsonb NOT NULL,PRIMARY KEY(user_id,project)
);
CREATE TABLE IF NOT EXISTS mobile_jobs(
 id uuid PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,request_key uuid NOT NULL,
 config jsonb NOT NULL,request jsonb NOT NULL,action text NOT NULL,state text NOT NULL DEFAULT 'queued',
 branch text NOT NULL,preparation_id text,bridge_pid integer,report jsonb NOT NULL DEFAULT '{}',reason text,
 last_monitor_at timestamptz,next_monitor_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,request_key)
);
CREATE TABLE IF NOT EXISTS mobile_events(id bigserial PRIMARY KEY,job_id uuid REFERENCES mobile_jobs(id),kind text NOT NULL,body jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS mobile_queue ON mobile_jobs(state,created_at);

CREATE TABLE IF NOT EXISTS native_runs(
 id uuid PRIMARY KEY,user_id text REFERENCES users(id),project text NOT NULL,request_key uuid NOT NULL,
 preparation_job_id uuid REFERENCES mobile_jobs(id),preparation_id text NOT NULL,config jsonb NOT NULL,request jsonb NOT NULL,
 platform text NOT NULL CHECK(platform IN ('Android','IOS')),build jsonb NOT NULL,candidate_sha text NOT NULL,
 state text NOT NULL DEFAULT 'queued',reason text,summary jsonb NOT NULL DEFAULT '{}',verdict text,
 bridge_pid integer,last_monitor_at timestamptz,next_monitor_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,request_key)
);
CREATE TABLE IF NOT EXISTS native_attempts(
 id uuid PRIMARY KEY,run_id uuid NOT NULL REFERENCES native_runs(id) ON DELETE CASCADE,ordinal integer NOT NULL,kind text NOT NULL,
 state text NOT NULL DEFAULT 'queued',selection jsonb NOT NULL DEFAULT '{}',results jsonb NOT NULL DEFAULT '[]',
 report jsonb NOT NULL DEFAULT '{}',evidence jsonb NOT NULL DEFAULT '{"files":[],"warnings":[]}',
 started_at timestamptz,finished_at timestamptz,UNIQUE(run_id,ordinal)
);
CREATE TABLE IF NOT EXISTS native_events(id bigserial PRIMARY KEY,run_id uuid REFERENCES native_runs(id) ON DELETE CASCADE,kind text NOT NULL,body jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS native_queue ON native_runs(state,created_at);
CREATE TABLE IF NOT EXISTS native_analyses(
 id uuid PRIMARY KEY,run_id uuid NOT NULL REFERENCES native_runs(id) ON DELETE CASCADE,
 request_key uuid NOT NULL,trigger text NOT NULL CHECK(trigger IN ('automatic','manual')),
 revision integer NOT NULL,source jsonb NOT NULL,state text NOT NULL DEFAULT 'queued',
 input jsonb,result jsonb,usage jsonb,reason text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,
 UNIQUE(run_id,request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS native_analysis_active ON native_analyses(run_id) WHERE state IN ('queued','running');
CREATE INDEX IF NOT EXISTS native_analysis_queue ON native_analyses(state,created_at);

ALTER TABLE cases ADD COLUMN IF NOT EXISTS needs_clarification boolean NOT NULL DEFAULT false;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS analysis_origin jsonb;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS story_id text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS archived_at timestamptz;
CREATE INDEX IF NOT EXISTS story_messages ON messages(user_id,project,agent,story_id,id DESC);
CREATE INDEX IF NOT EXISTS story_cases ON cases(user_id,project,source_id);
CREATE INDEX IF NOT EXISTS case_attempt_history ON attempts(case_id,functional_hash,created_at DESC);
CREATE INDEX IF NOT EXISTS case_execution_history ON browser_executions(case_id,created_at DESC);
CREATE INDEX IF NOT EXISTS case_automation_history ON automation_jobs(case_id,created_at DESC);
CREATE INDEX IF NOT EXISTS active_story_requests ON runs(user_id,project) WHERE state IN ('running','queued') AND request ? 'storyId';

CREATE TABLE IF NOT EXISTS ai_settings(user_id text PRIMARY KEY REFERENCES users(id), config jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_invocations(id bigserial PRIMARY KEY, agent text NOT NULL, model text NOT NULL, effort text NOT NULL, state text NOT NULL DEFAULT 'running', created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS ai_configuration jsonb;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS ai_configuration jsonb;
ALTER TABLE browser_executions ADD COLUMN IF NOT EXISTS ai_configuration jsonb;
ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS ai_configuration jsonb;
ALTER TABLE regression_runs ADD COLUMN IF NOT EXISTS ai_configuration jsonb;
ALTER TABLE native_analyses ADD COLUMN IF NOT EXISTS ai_configuration jsonb;

-- Team identity survives temporary invitations. No provider secrets in Postgres.
CREATE TABLE IF NOT EXISTS team_accounts(
 user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 grants jsonb NOT NULL, socket_path text, connected_at timestamptz
);

-- Only a digest of the Google team browser cookie survives an API restart.
CREATE TABLE IF NOT EXISTS team_google_sessions(
 user_id text PRIMARY KEY REFERENCES team_accounts(user_id) ON DELETE CASCADE,
 digest text UNIQUE NOT NULL, subject text NOT NULL, email text NOT NULL,
 origin text NOT NULL, audience text NOT NULL, expires_at timestamptz NOT NULL
);
