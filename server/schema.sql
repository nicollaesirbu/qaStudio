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
