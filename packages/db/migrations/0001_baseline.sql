-- AVATEAM (Team ERP) Community Edition — Clean Baseline Schema (PostgreSQL 16)
-- Generated deterministically by scripts/oss-export/generate-baseline.mjs
-- Contains pure schema DDL, RLS policies, functions, triggers, and generic constraints.

-- section: 0001_metamodel
CREATE TABLE accounts (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id),
  login         TEXT NOT NULL,
  email         TEXT,
  name          TEXT NOT NULL,
  surname       TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  type          TEXT NOT NULL DEFAULT 'user' CHECK (type IN ('user','group')),
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, login)
);

CREATE TABLE status_sets (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id),
  name        TEXT NOT NULL
);

CREATE TABLE statuses (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status_set_id    BIGINT NOT NULL REFERENCES status_sets(id) ON DELETE CASCADE,
  key              TEXT NOT NULL,
  name             TEXT NOT NULL,
  color            TEXT NOT NULL DEFAULT '#7f7f7f',
  font             TEXT NOT NULL DEFAULT 'normal' CHECK (font IN ('normal','strike')),
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  scope            TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all','each')),
  deadline_monitor BOOLEAN NOT NULL DEFAULT TRUE,
  hint             TEXT,
  is_initial       BOOLEAN NOT NULL DEFAULT FALSE,
  position         INT NOT NULL DEFAULT 0,
  UNIQUE (status_set_id, key)
);

CREATE TABLE object_types (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id),
  key           TEXT NOT NULL,
  name          TEXT NOT NULL,
  base          TEXT NOT NULL CHECK (base IN ('task','contact','project')),
  icon          TEXT,
  status_set_id BIGINT REFERENCES status_sets(id),
  position      INT NOT NULL DEFAULT 0,
  UNIQUE (account_id, key)
);

CREATE TABLE fields (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     BIGINT NOT NULL REFERENCES accounts(id),
  object_type_id BIGINT NOT NULL REFERENCES object_types(id) ON DELETE CASCADE,
  key            TEXT NOT NULL,
  name           TEXT NOT NULL,
  type           TEXT NOT NULL,
  options        JSONB NOT NULL DEFAULT '{}',
  set_name       TEXT NOT NULL DEFAULT 'Общий',
  position       INT NOT NULL DEFAULT 0,
  access         JSONB NOT NULL DEFAULT '{}',
  UNIQUE (object_type_id, key)
);

CREATE TABLE status_transitions (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status_set_id  BIGINT NOT NULL REFERENCES status_sets(id) ON DELETE CASCADE,
  from_status_id BIGINT REFERENCES statuses(id),
  to_status_id   BIGINT NOT NULL REFERENCES statuses(id),
  who            JSONB NOT NULL DEFAULT '{}',
  scenario_id    BIGINT,
  UNIQUE (status_set_id, from_status_id, to_status_id)
);

CREATE TABLE records (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id      BIGINT NOT NULL REFERENCES accounts(id),
  object_type_id  BIGINT NOT NULL REFERENCES object_types(id),
  seq             BIGINT,
  title           TEXT NOT NULL DEFAULT '',
  status_id       BIGINT REFERENCES statuses(id),
  project_id      BIGINT REFERENCES records(id),
  counterparty_id BIGINT REFERENCES records(id),
  parent_id       BIGINT REFERENCES records(id),
  author_id       BIGINT REFERENCES users(id),
  data            JSONB NOT NULL DEFAULT '{}',
  start_at        TIMESTAMPTZ,
  due_at          TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_records_type ON records(account_id, object_type_id, status_id);
CREATE INDEX idx_records_parent ON records(parent_id);
CREATE INDEX idx_records_data_gin ON records USING GIN (data jsonb_path_ops);

CREATE TABLE record_assignees (
  record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id),
  role      TEXT NOT NULL CHECK (role IN ('assignee','participant','auditor')),
  PRIMARY KEY (record_id, user_id, role)
);

CREATE TABLE record_actions (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id   BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  author_id   BIGINT REFERENCES users(id),
  type        TEXT NOT NULL CHECK (type IN ('comment','email','call','message','status_change','field_change','system')),
  direction   TEXT CHECK (direction IN ('in','out')),
  channel     TEXT,
  external_id TEXT,
  text        TEXT,
  payload     JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_actions_record ON record_actions(record_id, id);

CREATE TABLE record_links (
  id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  to_id   BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL DEFAULT 'rel'
);

CREATE TABLE directories (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  key TEXT NOT NULL, name TEXT NOT NULL, fields JSONB NOT NULL DEFAULT '[]',
  UNIQUE (account_id, key)
);
CREATE TABLE directory_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  directory_id BIGINT NOT NULL REFERENCES directories(id) ON DELETE CASCADE,
  data JSONB NOT NULL DEFAULT '{}'
);
CREATE TABLE data_tags (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  key TEXT NOT NULL, name TEXT NOT NULL, fields JSONB NOT NULL DEFAULT '[]',
  UNIQUE (account_id, key)
);
CREATE TABLE data_tag_values (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  data_tag_id BIGINT NOT NULL REFERENCES data_tags(id),
  data JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE buttons (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  object_type_id BIGINT NOT NULL REFERENCES object_types(id) ON DELETE CASCADE,
  label TEXT NOT NULL, color TEXT, target_status_id BIGINT REFERENCES statuses(id),
  show_conditions JSONB NOT NULL DEFAULT '{}', scenario_id BIGINT,
  in_menu BOOLEAN NOT NULL DEFAULT FALSE, who JSONB NOT NULL DEFAULT '{}',
  silent BOOLEAN NOT NULL DEFAULT FALSE, position INT NOT NULL DEFAULT 0
);

CREATE TABLE scenarios (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  object_type_id BIGINT REFERENCES object_types(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trigger JSONB NOT NULL,
  conditions JSONB NOT NULL DEFAULT '{"logic":"AND","items":[]}',
  actions JSONB NOT NULL DEFAULT '[]',
  queue BOOLEAN NOT NULL DEFAULT TRUE,
  notify BOOLEAN NOT NULL DEFAULT TRUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  position INT NOT NULL DEFAULT 0
);

CREATE TABLE domain_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id),
  aggregate_type TEXT NOT NULL,
  aggregate_id   BIGINT NOT NULL,
  type           TEXT NOT NULL,
  payload        JSONB NOT NULL DEFAULT '{}',
  actor_id       BIGINT REFERENCES users(id),
  occurred_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_events_aggregate ON domain_events(aggregate_type, aggregate_id);

CREATE TABLE outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id BIGINT NOT NULL REFERENCES domain_events(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','dead')),
  attempts INT NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at TIMESTAMPTZ
);
CREATE INDEX idx_outbox_pending ON outbox(status, available_at);

-- section: 0002_auth
CREATE TABLE IF NOT EXISTS sessions (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,           -- sha256(raw token), hex
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  user_agent   TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- section: 0003_roles
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member'
  CHECK (role IN ('owner', 'admin', 'member'));

UPDATE users SET role = 'owner' WHERE login = 'admin' AND type = 'user';

-- section: 0004_teams
CREATE TABLE IF NOT EXISTS teams (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, name)
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id  BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);

ALTER TABLE records ADD COLUMN IF NOT EXISTS team_id BIGINT REFERENCES teams(id);
CREATE INDEX IF NOT EXISTS idx_records_team ON records(team_id);

-- section: 0005_views
CREATE TABLE IF NOT EXISTS saved_views (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_type_id BIGINT NOT NULL REFERENCES object_types(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  conditions JSONB NOT NULL DEFAULT '{}',
  view TEXT,
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_saved_views_user_type ON saved_views(user_id, object_type_id);

-- section: 0006_directories
CREATE TABLE IF NOT EXISTS directory_values (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  directory_id BIGINT NOT NULL REFERENCES directories(id) ON DELETE CASCADE,
  value        TEXT NOT NULL,
  color        TEXT,
  position     INT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_dirvalues_dir ON directory_values(directory_id);

-- section: 0007_ai
CREATE TABLE IF NOT EXISTS ai_agents (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  model TEXT,
  temperature REAL NOT NULL DEFAULT 0.5,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_sources (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  agent_id BIGINT REFERENCES ai_agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_sources_agent ON ai_sources(agent_id);

-- section: 0008_notifications
CREATE TABLE IF NOT EXISTS notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  record_id BIGINT REFERENCES records(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read_at);

-- section: 0009_time
CREATE TABLE IF NOT EXISTS time_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  minutes INT NOT NULL CHECK (minutes > 0),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_time_record ON time_entries(record_id);

-- section: 0010_permissions
CREATE TABLE IF NOT EXISTS object_permissions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  object_type_id BIGINT NOT NULL REFERENCES object_types(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  can_view BOOLEAN NOT NULL DEFAULT TRUE,
  can_create BOOLEAN NOT NULL DEFAULT TRUE,
  can_edit BOOLEAN NOT NULL DEFAULT TRUE,
  can_delete BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (object_type_id, role)
);

-- section: 0011_reports
CREATE TABLE IF NOT EXISTS reports (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  config JSONB NOT NULL DEFAULT '{}',
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reports_account ON reports(account_id, id);

-- section: 0012_email
CREATE TABLE IF NOT EXISTS email_mailboxes (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_address TEXT NOT NULL,
  display_name  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, email_address)
);
CREATE INDEX IF NOT EXISTS idx_email_mailboxes_user ON email_mailboxes(account_id, user_id);

CREATE TABLE IF NOT EXISTS email_messages (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mailbox_id  BIGINT NOT NULL REFERENCES email_mailboxes(id) ON DELETE CASCADE,
  folder      TEXT NOT NULL CHECK (folder IN ('inbox','sent','drafts','archive','trash')),
  direction   TEXT NOT NULL CHECK (direction IN ('in','out')),
  from_name   TEXT,
  from_email  TEXT NOT NULL,
  to_addrs    JSONB NOT NULL DEFAULT '[]',
  cc_addrs    JSONB NOT NULL DEFAULT '[]',
  subject     TEXT NOT NULL DEFAULT '',
  body_text   TEXT NOT NULL DEFAULT '',
  body_html   TEXT,
  is_read     BOOLEAN NOT NULL DEFAULT FALSE,
  is_starred  BOOLEAN NOT NULL DEFAULT FALSE,
  thread_id   TEXT,
  in_reply_to BIGINT,
  message_id  TEXT,
  contact_id  BIGINT REFERENCES records(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_email_messages_folder ON email_messages(account_id, mailbox_id, folder);
CREATE INDEX IF NOT EXISTS idx_email_messages_mailbox ON email_messages(mailbox_id);
CREATE INDEX IF NOT EXISTS idx_email_messages_thread ON email_messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_email_messages_contact ON email_messages(contact_id);

CREATE TABLE IF NOT EXISTS email_attachments (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id BIGINT NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  filename   TEXT NOT NULL,
  mime_type  TEXT,
  size_bytes BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_attachments_message ON email_attachments(message_id);

-- section: 0013_record_attachments
CREATE TABLE IF NOT EXISTS record_attachments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT,
  size_bytes BIGINT,
  source_email_attachment_id BIGINT REFERENCES email_attachments(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_record_attachments_record ON record_attachments(record_id);

-- section: 0014_email_extra
ALTER TABLE email_mailboxes ADD COLUMN IF NOT EXISTS signature TEXT NOT NULL DEFAULT '';
ALTER TABLE email_messages  ADD COLUMN IF NOT EXISTS bcc_addrs JSONB NOT NULL DEFAULT '[]';

-- section: 0015_ai_provider
ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS tools_enabled BOOLEAN NOT NULL DEFAULT false;

-- section: 0016_api_keys
CREATE TABLE IF NOT EXISTS api_keys (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL,                  -- sha256(raw token), hex
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(token_hash)
);

CREATE INDEX IF NOT EXISTS idx_api_keys_account ON api_keys(account_id);

-- section: 0017_webhooks
CREATE TABLE IF NOT EXISTS webhooks (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  url         TEXT NOT NULL,
  secret      TEXT NOT NULL,
  events      JSONB NOT NULL DEFAULT '[]',
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhooks_account ON webhooks(account_id);

-- section: 0018_field_row_perms
ALTER TABLE object_permissions
  ADD COLUMN IF NOT EXISTS row_scope TEXT NOT NULL DEFAULT 'all'
  CHECK (row_scope IN ('all', 'own', 'team'));

CREATE TABLE IF NOT EXISTS field_permissions (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  object_type_id BIGINT NOT NULL REFERENCES object_types(id) ON DELETE CASCADE,
  field_key      TEXT NOT NULL,
  role           TEXT NOT NULL,
  can_view       BOOLEAN NOT NULL DEFAULT TRUE,
  can_edit       BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (account_id, object_type_id, field_key, role)
);

CREATE INDEX IF NOT EXISTS idx_field_permissions_type_role
  ON field_permissions (object_type_id, role);

-- section: 0019_workflows
CREATE TABLE IF NOT EXISTS workflows (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  trigger     JSONB NOT NULL DEFAULT '{}',
  steps       JSONB NOT NULL DEFAULT '[]',
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workflows_account ON workflows(account_id);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  workflow_id   BIGINT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status        TEXT NOT NULL,
  trigger_event JSONB,
  step_log      JSONB NOT NULL DEFAULT '[]',
  error         TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow
  ON workflow_runs(workflow_id, started_at DESC);

-- section: 0020_calendar
CREATE TABLE IF NOT EXISTS calendar_accounts (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL CHECK (provider IN ('google','yandex','caldav','ics')),
  name        TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT '#3d85c6',
  config      JSONB NOT NULL DEFAULT '{}',
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_calendar_accounts_user ON calendar_accounts(account_id, user_id);

CREATE TABLE IF NOT EXISTS calendar_events (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_user_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  calendar_account_id BIGINT REFERENCES calendar_accounts(id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  start_at            TIMESTAMPTZ NOT NULL,
  end_at              TIMESTAMPTZ,
  all_day             BOOLEAN NOT NULL DEFAULT false,
  location            TEXT,
  record_id           BIGINT REFERENCES records(id) ON DELETE SET NULL,
  external_id         TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_window ON calendar_events(account_id, start_at);

-- section: 0021_email_labels
CREATE TABLE IF NOT EXISTS email_labels (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#3d85c6',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_labels_user ON email_labels(account_id, user_id);

CREATE TABLE IF NOT EXISTS email_message_labels (
  message_id BIGINT NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  label_id   BIGINT NOT NULL REFERENCES email_labels(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, label_id)
);
CREATE INDEX IF NOT EXISTS idx_email_message_labels_label ON email_message_labels(label_id);

-- section: 0022_email_settings
ALTER TABLE email_mailboxes ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';

-- section: 0023_data_tags
ALTER TABLE record_actions DROP CONSTRAINT IF EXISTS record_actions_type_check;
ALTER TABLE record_actions ADD CONSTRAINT record_actions_type_check
  CHECK (type IN ('comment','email','call','message','status_change','field_change','system','data_tag'));

CREATE TABLE IF NOT EXISTS data_tags (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key            TEXT NOT NULL,
  name           TEXT NOT NULL,
  color          TEXT,
  icon           TEXT,
  applies_to     TEXT[] NOT NULL DEFAULT '{}',
  fields         JSONB NOT NULL DEFAULT '[]',
  summary_config JSONB NOT NULL DEFAULT '{}',
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, key)
);

CREATE INDEX IF NOT EXISTS idx_data_tags_account ON data_tags(account_id);

CREATE TABLE IF NOT EXISTS data_tag_entries (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  data_tag_id BIGINT NOT NULL REFERENCES data_tags(id) ON DELETE CASCADE,
  record_id   BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  action_id   BIGINT REFERENCES record_actions(id) ON DELETE SET NULL,
  values      JSONB NOT NULL DEFAULT '{}',
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_data_tag_entries_record ON data_tag_entries(record_id);
CREATE INDEX IF NOT EXISTS idx_data_tag_entries_tag ON data_tag_entries(data_tag_id);
CREATE INDEX IF NOT EXISTS idx_data_tag_entries_values ON data_tag_entries USING gin(values jsonb_path_ops);

CREATE TABLE IF NOT EXISTS data_tag_summaries (
  data_tag_id BIGINT NOT NULL REFERENCES data_tags(id) ON DELETE CASCADE,
  record_id   BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  summary     JSONB NOT NULL DEFAULT '{}',
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (data_tag_id, record_id)
);

-- section: 0024_data_tags_extend
ALTER TABLE data_tags ADD COLUMN IF NOT EXISTS color          TEXT;
ALTER TABLE data_tags ADD COLUMN IF NOT EXISTS icon           TEXT;
ALTER TABLE data_tags ADD COLUMN IF NOT EXISTS applies_to     TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE data_tags ADD COLUMN IF NOT EXISTS summary_config JSONB NOT NULL DEFAULT '{}';
ALTER TABLE data_tags ADD COLUMN IF NOT EXISTS is_active      BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE data_tags ADD COLUMN IF NOT EXISTS created_at     TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE data_tags ADD COLUMN IF NOT EXISTS updated_at     TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_data_tags_account ON data_tags(account_id);

DROP TABLE IF EXISTS data_tag_values;

-- section: 0025_data_tags_indexes
CREATE INDEX IF NOT EXISTS idx_data_tag_entries_tag_record ON data_tag_entries(data_tag_id, record_id);

CREATE INDEX IF NOT EXISTS idx_data_tag_summaries_record ON data_tag_summaries(record_id);

ALTER TABLE data_tags DROP CONSTRAINT IF EXISTS data_tags_account_id_fkey;
ALTER TABLE data_tags ADD CONSTRAINT data_tags_account_id_fkey
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;

-- section: 0026_comment_features
ALTER TABLE record_actions ADD COLUMN IF NOT EXISTS parent_action_id BIGINT REFERENCES record_actions(id) ON DELETE CASCADE;
ALTER TABLE record_actions ADD COLUMN IF NOT EXISTS is_hidden    BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE record_actions ADD COLUMN IF NOT EXISTS is_pinned    BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE record_actions ADD COLUMN IF NOT EXISTS is_deleted   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE record_actions ADD COLUMN IF NOT EXISTS edited_at    TIMESTAMPTZ;
ALTER TABLE record_actions ADD COLUMN IF NOT EXISTS edit_history JSONB NOT NULL DEFAULT '[]';

CREATE INDEX IF NOT EXISTS idx_record_actions_parent ON record_actions(parent_action_id) WHERE parent_action_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_record_actions_pinned ON record_actions(record_id) WHERE is_pinned;

-- section: 0027_sla
ALTER TABLE statuses ADD COLUMN IF NOT EXISTS time_limit_minutes INT;

ALTER TABLE records ADD COLUMN IF NOT EXISTS status_since TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE records ADD COLUMN IF NOT EXISTS sla_notified_at TIMESTAMPTZ;

ALTER TABLE status_transitions ADD COLUMN IF NOT EXISTS require_comment BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE status_transitions ADD COLUMN IF NOT EXISTS allowed_roles TEXT[];

CREATE INDEX IF NOT EXISTS idx_records_sla
  ON records (status_id, status_since)
  WHERE sla_notified_at IS NULL;

-- section: 0028_webhook_delivery
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id      BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  webhook_id      BIGINT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event           TEXT NOT NULL,
  payload         JSONB NOT NULL DEFAULT '{}',
  attempt         INT NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'pending',
  response_status INT,
  response_body   TEXT,
  duration_ms     INT,
  next_retry_at   TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook
  ON webhook_deliveries(webhook_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due
  ON webhook_deliveries(next_retry_at)
  WHERE status = 'pending';

ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS failure_count INT NOT NULL DEFAULT 0;
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS disabled_at   TIMESTAMPTZ;
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS last_error    TEXT;

-- section: 0029_email_bindings
CREATE TABLE IF NOT EXISTS email_bindings (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id   BIGINT NOT NULL,
  address     TEXT NOT NULL,
  config      JSONB NOT NULL DEFAULT '{}',
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, address)
);

CREATE INDEX IF NOT EXISTS idx_email_bindings_account_address
  ON email_bindings(account_id, address);

-- section: 0030_sla_deadline
ALTER TABLE records ADD COLUMN IF NOT EXISTS sla_deadline_at TIMESTAMPTZ;

UPDATE records r
   SET sla_deadline_at = r.status_since + make_interval(mins => s.time_limit_minutes)
  FROM statuses s
 WHERE s.id = r.status_id
   AND s.time_limit_minutes IS NOT NULL
   AND r.sla_deadline_at IS NULL;

DROP INDEX IF EXISTS idx_records_sla;
CREATE INDEX IF NOT EXISTS idx_records_sla_deadline
  ON records (sla_deadline_at)
  WHERE sla_notified_at IS NULL AND sla_deadline_at IS NOT NULL;

-- section: 0031_webhook_bindings_hardening
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_account
  ON webhook_deliveries (account_id);

ALTER TABLE webhook_deliveries DROP CONSTRAINT IF EXISTS ck_webhook_deliveries_status;
ALTER TABLE webhook_deliveries
  ADD CONSTRAINT ck_webhook_deliveries_status
  CHECK (status IN ('pending', 'success', 'failed', 'dead'));

DROP INDEX IF EXISTS idx_webhook_deliveries_due;
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due
  ON webhook_deliveries (next_retry_at)
  WHERE status = 'pending' AND next_retry_at IS NOT NULL;

ALTER TABLE email_bindings DROP CONSTRAINT IF EXISTS email_bindings_account_id_address_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_bindings_account_lower_address
  ON email_bindings (account_id, lower(address));

-- section: 0032_auth_hardening
CREATE TABLE IF NOT EXISTS auth_audit (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT REFERENCES accounts(id) ON DELETE CASCADE,
  login       TEXT,
  ip          TEXT,
  event       TEXT NOT NULL,  -- login_success | login_failed | logout | locked | ip_blocked
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_audit_login ON auth_audit (login, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_audit_ip    ON auth_audit (ip, created_at DESC);

CREATE TABLE IF NOT EXISTS ip_allowlist (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  cidr        TEXT NOT NULL,
  label       TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ip_allowlist_account
  ON ip_allowlist (account_id) WHERE is_active;

-- section: 0033_auth_audit_indexes
DROP INDEX IF EXISTS idx_auth_audit_login;
DROP INDEX IF EXISTS idx_auth_audit_ip;

CREATE INDEX IF NOT EXISTS idx_auth_audit_login_failed
  ON auth_audit (login, created_at DESC)
  WHERE event = 'login_failed';

CREATE INDEX IF NOT EXISTS idx_auth_audit_ip_failed
  ON auth_audit (ip, created_at DESC)
  WHERE event = 'login_failed';

-- section: 0034_planners
CREATE TABLE IF NOT EXISTS planners (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  object_type_id BIGINT NOT NULL REFERENCES object_types(id) ON DELETE CASCADE,
  template       JSONB NOT NULL DEFAULT '{}',
  schedule       JSONB NOT NULL,
  next_run_at    TIMESTAMPTZ NOT NULL,
  last_run_at    TIMESTAMPTZ,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_planners_account ON planners(account_id);

CREATE INDEX IF NOT EXISTS idx_planners_due
  ON planners (next_run_at)
  WHERE is_active;

-- section: 0035_planners_fk_index
CREATE INDEX IF NOT EXISTS idx_planners_object_type
  ON planners (object_type_id);

-- section: 0036_rls
DO $$
DECLARE t text;
BEGIN
  EXECUTE format('ALTER DATABASE %I SET app.current_account = %L', current_database(), '1');
  PERFORM set_config('app.current_account', '1', false);

  FOR t IN
    SELECT table_name
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND column_name = 'account_id'
       AND table_name <> 'auth_audit'      -- особый случай: NULL account_id (см. ниже)
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I '
      'USING (account_id = current_setting(''app.current_account'', true)::bigint) '
      'WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)',
      t
    );
  END LOOP;
END $$;

ALTER TABLE auth_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_audit FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON auth_audit;
CREATE POLICY account_isolation ON auth_audit
  USING (account_id IS NULL OR account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id IS NULL OR account_id = current_setting('app.current_account', true)::bigint);

-- section: 0037_rls_app_role
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    CREATE ROLE avateam_app LOGIN PASSWORD 'avateam_app'
      NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO avateam_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO avateam_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO avateam_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO avateam_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO avateam_app;

ALTER ROLE avateam_app SET app.current_account = '1';

-- section: 0038_rls_policy_harden
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT table_name FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'account_id'
       AND table_name <> 'auth_audit'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I '
      'USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint) '
      'WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)',
      t
    );
  END LOOP;
END $$;

DROP POLICY IF EXISTS account_isolation ON auth_audit;
CREATE POLICY account_isolation ON auth_audit
  USING (account_id IS NULL OR account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id IS NULL OR account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

-- section: 0039_record_links_index
CREATE UNIQUE INDEX IF NOT EXISTS uq_record_links_pair
  ON record_links (from_id, to_id, kind);
CREATE INDEX IF NOT EXISTS idx_record_links_to ON record_links (to_id);
CREATE INDEX IF NOT EXISTS idx_record_links_from ON record_links (from_id);

-- section: 0040_documents
CREATE TABLE IF NOT EXISTS document_templates (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  object_type_id BIGINT REFERENCES object_types(id) ON DELETE SET NULL, -- NULL = любой тип
  body           TEXT NOT NULL DEFAULT '',
  format         TEXT NOT NULL DEFAULT 'markdown' CHECK (format IN ('text', 'markdown', 'html')),
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_document_templates_account ON document_templates (account_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_document_templates_type ON document_templates (object_type_id);

CREATE TABLE IF NOT EXISTS documents (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id   BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  template_id BIGINT REFERENCES document_templates(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  content     TEXT NOT NULL,
  format      TEXT NOT NULL DEFAULT 'markdown',
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_documents_record ON documents (record_id, id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_templates', 'documents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I '
      'USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint) '
      'WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)',
      t
    );
  END LOOP;
END $$;

-- section: 0041_notification_prefs
CREATE TABLE IF NOT EXISTS notification_prefs (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_types    TEXT[] NOT NULL DEFAULT '{}',
  digest_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, user_id)
);

ALTER TABLE notification_prefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_prefs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON notification_prefs;
CREATE POLICY account_isolation ON notification_prefs
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

-- section: 0042_status_wip_limit
ALTER TABLE statuses ADD COLUMN IF NOT EXISTS wip_limit INT;

-- section: 0043_rls_accounts
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_self ON accounts;
CREATE POLICY account_self ON accounts
  USING (id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (id = NULLIF(current_setting('app.current_account', true), '')::bigint);

-- section: 0044_email_external_accounts
CREATE TABLE IF NOT EXISTS email_external_accounts (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_name     TEXT NOT NULL DEFAULT '',
  from_email    TEXT NOT NULL,
  smtp_host     TEXT NOT NULL,
  smtp_port     INTEGER NOT NULL DEFAULT 587,
  smtp_user     TEXT NOT NULL DEFAULT '',
  smtp_pass     TEXT NOT NULL DEFAULT '',
  use_ssl       BOOLEAN NOT NULL DEFAULT false, -- SSL (обычно порт 465)
  use_tls       BOOLEAN NOT NULL DEFAULT false, -- STARTTLS (обычно порт 587)
  reply_to_self BOOLEAN NOT NULL DEFAULT false, -- получать ответы на этот же адрес
  save_to_sent  BOOLEAN NOT NULL DEFAULT true,  -- сохранять копию в «Отправленные»
  is_default    BOOLEAN NOT NULL DEFAULT false, -- адрес по умолчанию для отправки
  signature     TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_ext_accounts_user ON email_external_accounts(account_id, user_id);

-- section: 0045_perf_indexes
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_records_title_trgm
  ON records USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_records_data_text_trgm
  ON records USING gin ((data::text) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_record_actions_text_trgm
  ON record_actions USING gin (text gin_trgm_ops)
  WHERE text IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_records_acct_type_id_desc
  ON records (account_id, object_type_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_records_account_author
  ON records (account_id, author_id);

CREATE INDEX IF NOT EXISTS idx_records_reminder_pending
  ON records (id)
  WHERE (data->>'reminderAt') IS NOT NULL AND (data->>'reminderFiredAt') IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_record_actions_planfix_comment_id
  ON record_actions ((payload->>'_planfixCommentId'))
  WHERE payload ? '_planfixCommentId';

DROP INDEX IF EXISTS idx_records_data_gin;

-- section: 0046_rls_backfill_post0036
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT table_name
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND column_name = 'account_id'
       AND table_name <> 'auth_audit'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I '
      'USING (account_id = current_setting(''app.current_account'', true)::bigint) '
      'WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)',
      t
    );
  END LOOP;
END $$;

-- section: 0047_email_imap_accounts
CREATE TABLE IF NOT EXISTS email_imap_accounts (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mailbox_id   BIGINT REFERENCES email_mailboxes(id) ON DELETE SET NULL,
  imap_host    TEXT NOT NULL,
  imap_port    INTEGER NOT NULL DEFAULT 993,
  imap_user    TEXT NOT NULL,
  imap_pass    TEXT NOT NULL DEFAULT '',
  use_ssl      BOOLEAN NOT NULL DEFAULT true,   -- прямой TLS (993); false = STARTTLS/143
  folder       TEXT NOT NULL DEFAULT 'INBOX',
  enabled      BOOLEAN NOT NULL DEFAULT true,
  last_uid     BIGINT NOT NULL DEFAULT 0,       -- курсор: тянем UID > last_uid
  last_sync_at TIMESTAMPTZ,
  last_error   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_imap_accounts_user ON email_imap_accounts(account_id, user_id);

-- section: 0048_imap_delete_on_fetch
ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS delete_on_fetch BOOLEAN NOT NULL DEFAULT false;

-- section: 0049_mailbox_link
ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS smtp_account_id BIGINT
    REFERENCES email_external_accounts(id) ON DELETE SET NULL;

-- section: 0050_smtp_use_incoming
ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS smtp_use_incoming BOOLEAN NOT NULL DEFAULT true;

-- section: 0051_mail_oauth
ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS auth_type TEXT NOT NULL DEFAULT 'password',      -- password | oauth
  ADD COLUMN IF NOT EXISTS oauth_provider TEXT,                             -- google | microsoft | yandex
  ADD COLUMN IF NOT EXISTS oauth_refresh_token TEXT,                        -- шифрованный
  ADD COLUMN IF NOT EXISTS oauth_access_token TEXT,                         -- шифрованный, короткоживущий
  ADD COLUMN IF NOT EXISTS oauth_expires_at TIMESTAMPTZ;

-- section: 0052_calendar_outlook_provider
ALTER TABLE calendar_accounts DROP CONSTRAINT IF EXISTS calendar_accounts_provider_check;
ALTER TABLE calendar_accounts
  ADD CONSTRAINT calendar_accounts_provider_check
  CHECK (provider = ANY (ARRAY['google','yandex','caldav','ics','outlook']));

-- section: 0053_message_source_account
ALTER TABLE email_messages
  ADD COLUMN IF NOT EXISTS imap_account_id BIGINT REFERENCES email_imap_accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_email_messages_imap_account
  ON email_messages(mailbox_id, imap_account_id);

UPDATE email_messages m
   SET imap_account_id = a.id
  FROM email_imap_accounts a
 WHERE m.imap_account_id IS NULL
   AND m.direction = 'in'
   AND m.account_id = a.account_id
   AND (
     EXISTS (SELECT 1 FROM jsonb_array_elements(m.to_addrs) t
              WHERE lower(t->>'email') = lower(a.imap_user))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(m.cc_addrs) c
                 WHERE lower(c->>'email') = lower(a.imap_user))
   );

-- section: 0054_message_source_address
ALTER TABLE email_messages
  ADD COLUMN IF NOT EXISTS source_address TEXT;

CREATE INDEX IF NOT EXISTS idx_email_messages_unassigned
  ON email_messages(mailbox_id, folder) WHERE imap_account_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_email_messages_from_lower
  ON email_messages(mailbox_id, lower(from_email));

CREATE INDEX IF NOT EXISTS idx_email_messages_source_address
  ON email_messages(mailbox_id, lower(source_address));

-- section: 0055_message_source_backfill
UPDATE email_messages m
   SET imap_account_id = a.id
  FROM email_mailboxes mb, email_imap_accounts a
 WHERE m.imap_account_id IS NULL
   AND m.direction = 'out'
   AND m.mailbox_id = mb.id
   AND a.account_id = mb.account_id AND a.user_id = mb.user_id
   AND lower(m.from_email) = lower(a.imap_user);

UPDATE email_messages m
   SET imap_account_id = a.id
  FROM email_mailboxes mb, email_imap_accounts a
 WHERE m.imap_account_id IS NULL
   AND m.direction = 'in'
   AND m.mailbox_id = mb.id
   AND a.account_id = mb.account_id AND a.user_id = mb.user_id
   AND EXISTS (
     SELECT 1 FROM jsonb_array_elements(m.bcc_addrs) b
      WHERE lower(b->>'email') = lower(a.imap_user)
   );

UPDATE email_messages m
   SET imap_account_id = one.id
  FROM email_mailboxes mb
  JOIN LATERAL (
    SELECT a.id
      FROM email_imap_accounts a
     WHERE a.account_id = mb.account_id AND a.user_id = mb.user_id
     GROUP BY a.id
  ) one ON TRUE
 WHERE m.imap_account_id IS NULL
   AND m.direction = 'in'
   AND m.mailbox_id = mb.id
   AND COALESCE(m.message_id, '') NOT LIKE '<demo-%'
   AND (SELECT count(*) FROM email_imap_accounts a2
         WHERE a2.account_id = mb.account_id AND a2.user_id = mb.user_id) = 1;

UPDATE email_messages m
   SET source_address = a.imap_user
  FROM email_imap_accounts a
 WHERE m.imap_account_id = a.id
   AND m.source_address IS NULL;

-- section: 0056_message_source_owner_fix
UPDATE email_messages m
   SET imap_account_id = NULL
  FROM email_mailboxes mb, email_imap_accounts a
 WHERE m.imap_account_id = a.id
   AND m.mailbox_id = mb.id
   AND (a.user_id <> mb.user_id OR a.account_id <> mb.account_id);

-- section: 0061_file_storage
ALTER TABLE record_attachments
  ADD COLUMN IF NOT EXISTS storage_key TEXT,        -- относительный путь в хранилище
  ADD COLUMN IF NOT EXISTS sha256      TEXT,        -- контрольная сумма содержимого
  ADD COLUMN IF NOT EXISTS source      TEXT,        -- 'planfix' | 'email' | 'upload'
  ADD COLUMN IF NOT EXISTS external_id TEXT,        -- id файла в системе-источнике
  ADD COLUMN IF NOT EXISTS extracted   JSONB;       -- что распознали в документе

CREATE UNIQUE INDEX IF NOT EXISTS uq_record_attachments_external
  ON record_attachments(record_id, source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_record_attachments_sha
  ON record_attachments(sha256) WHERE sha256 IS NOT NULL;

-- section: 0062_email_attachment_storage
ALTER TABLE email_attachments
  ADD COLUMN IF NOT EXISTS storage_key TEXT,
  ADD COLUMN IF NOT EXISTS sha256      TEXT,
  ADD COLUMN IF NOT EXISTS content_id  TEXT;   -- cid: для картинок внутри письма

CREATE UNIQUE INDEX IF NOT EXISTS uq_email_attachments_message_file
  ON email_attachments(message_id, filename, COALESCE(sha256, ''));

-- section: 0063_mail_filters
CREATE TABLE IF NOT EXISTS mail_filters (
  id          bigserial PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        text NOT NULL,
  conditions  jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mail_filters_owner_idx
  ON mail_filters (account_id, user_id, sort_order, id);

ALTER TABLE mail_filters ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_filters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON mail_filters;
CREATE POLICY account_isolation ON mail_filters
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

GRANT SELECT, INSERT, UPDATE, DELETE ON mail_filters TO avateam_app;
GRANT USAGE, SELECT ON SEQUENCE mail_filters_id_seq TO avateam_app;

-- section: 0064_contact_organization
INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, 'organization', 'Организация', 'string', '{}'::jsonb, 'Общий',
       COALESCE((SELECT MAX(position) + 1 FROM fields WHERE object_type_id = ot.id), 0)
  FROM object_types ot
 WHERE ot.key = 'contact'
   AND NOT EXISTS (
     SELECT 1 FROM fields f WHERE f.object_type_id = ot.id AND f.key = 'organization'
   );

-- section: 0065_record_pages
CREATE TABLE IF NOT EXISTS record_pages (
  id         bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  content    text NOT NULL DEFAULT '',      -- размеченное содержимое
  plain      text NOT NULL DEFAULT '',      -- то же простым текстом, для поиска
  updated_by bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (record_id)
);

CREATE INDEX IF NOT EXISTS record_pages_account_idx ON record_pages (account_id, record_id);
CREATE INDEX IF NOT EXISTS record_pages_plain_trgm ON record_pages USING gin (plain gin_trgm_ops);

ALTER TABLE record_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE record_pages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON record_pages;
CREATE POLICY account_isolation ON record_pages
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

GRANT SELECT, INSERT, UPDATE, DELETE ON record_pages TO avateam_app;
GRANT USAGE, SELECT ON SEQUENCE record_pages_id_seq TO avateam_app;

-- section: 0066_user_is_staff
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_staff BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN users.is_staff IS
  'TRUE — сотрудник компании (видит внутренние комментарии). FALSE — внешний пользователь: клиент или контакт с личным кабинетом.';

CREATE INDEX IF NOT EXISTS idx_users_external
  ON users (account_id) WHERE NOT is_staff;

-- section: 0067_user_kind_client
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'staff'
    CHECK (kind IN ('staff', 'client'));

COMMENT ON COLUMN users.kind IS
  'staff — сотрудник компании; client — внешний пользователь (клиент/контакт) с личным кабинетом.';

UPDATE users SET kind = 'client' WHERE is_staff = FALSE AND kind <> 'client';

DROP INDEX IF EXISTS idx_users_external;
ALTER TABLE users DROP COLUMN IF EXISTS is_staff;
ALTER TABLE users
  ADD COLUMN is_staff BOOLEAN GENERATED ALWAYS AS (kind = 'staff') STORED;

COMMENT ON COLUMN users.is_staff IS
  'Производное от kind: TRUE для сотрудника. Задавать напрямую нельзя — меняйте kind.';

CREATE INDEX IF NOT EXISTS idx_users_external
  ON users (account_id) WHERE NOT is_staff;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_client_role_chk;
ALTER TABLE users
  ADD CONSTRAINT users_client_role_chk CHECK (kind = 'staff' OR role = 'member');

-- section: 0068_mail_category
ALTER TABLE email_messages
  ADD COLUMN IF NOT EXISTS category TEXT
    CHECK (category IN ('social', 'newsletter', 'service', 'personal'));

CREATE INDEX IF NOT EXISTS email_messages_category_idx
  ON email_messages (mailbox_id, folder, category)
  WHERE category IS NOT NULL;

-- section: 0069_mail_rules
CREATE TABLE IF NOT EXISTS mail_rules (
  id         bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_type text NOT NULL CHECK (match_type IN ('from_email', 'from_domain', 'subject')),
  pattern    text NOT NULL,
  category   text NOT NULL CHECK (category IN ('social', 'newsletter', 'service', 'personal')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, user_id, match_type, pattern)
);

CREATE INDEX IF NOT EXISTS mail_rules_owner_idx ON mail_rules (account_id, user_id, id);

ALTER TABLE mail_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON mail_rules;
CREATE POLICY account_isolation ON mail_rules
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

GRANT SELECT, INSERT, UPDATE, DELETE ON mail_rules TO avateam_app;
GRANT USAGE, SELECT ON SEQUENCE mail_rules_id_seq TO avateam_app;

-- section: 0070_dev_boards
CREATE TABLE IF NOT EXISTS boards (
  id             bigserial PRIMARY KEY,
  account_id     bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id     bigint REFERENCES records(id) ON DELETE CASCADE,
  object_type_id bigint REFERENCES object_types(id) ON DELETE SET NULL,
  name           text NOT NULL,
  kind           text NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard', 'sprint')),
  starts_on      date,
  ends_on        date,
  goal           text,
  is_private     boolean NOT NULL DEFAULT false,
  position       integer NOT NULL DEFAULT 0,
  archived_at    timestamptz,
  created_by     bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((starts_on IS NULL) = (ends_on IS NULL)),
  CHECK (starts_on IS NULL OR starts_on <= ends_on)
);

CREATE INDEX IF NOT EXISTS boards_project_idx ON boards (account_id, project_id, position, id);

CREATE TABLE IF NOT EXISTS board_columns (
  id          bigserial PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  board_id    bigint NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name        text NOT NULL,
  color       text,
  position    integer NOT NULL DEFAULT 0,
  status_key  text,
  /*
   * Смысл этапа. В Weeek колонка — просто название, но без этого признака
   * нельзя посчитать ни время цикла, ни время ожидания: система не знает,
   * какая колонка означает работу, а какая — ожидание чужого ответа.
   */
  stage       text NOT NULL DEFAULT 'active'
              CHECK (stage IN ('backlog', 'active', 'waiting', 'review', 'done', 'cancelled')),
  wip_limit   integer CHECK (wip_limit IS NULL OR wip_limit > 0),
  wip_minutes integer CHECK (wip_minutes IS NULL OR wip_minutes > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS board_columns_board_idx ON board_columns (board_id, position, id);

CREATE TABLE IF NOT EXISTS record_locations (
  id         bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  board_id   bigint NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  column_id  bigint NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
  sort_rank  numeric(30, 15) NOT NULL DEFAULT 0,
  is_primary boolean NOT NULL DEFAULT false,
  added_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (record_id, board_id)
);

CREATE INDEX IF NOT EXISTS record_locations_column_idx
  ON record_locations (column_id, sort_rank, id);
CREATE UNIQUE INDEX IF NOT EXISTS record_locations_primary_idx
  ON record_locations (record_id) WHERE is_primary;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['boards', 'board_columns', 'record_locations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I '
      'USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint) '
      'WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
  END LOOP;
END $$;

GRANT USAGE, SELECT ON SEQUENCE boards_id_seq, board_columns_id_seq, record_locations_id_seq TO avateam_app;

-- section: 0071_mail_category_manual
ALTER TABLE email_messages
  ADD COLUMN IF NOT EXISTS category_manual BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN email_messages.category_manual IS
  'Полку выбрал человек: автоматический разбор и правила её не меняют';

-- section: 0072_board_close
ALTER TABLE boards ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS board_results (
  board_id       BIGINT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
  account_id     BIGINT NOT NULL,
  closed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by      BIGINT,
  planned_points NUMERIC NOT NULL DEFAULT 0,
  done_points    NUMERIC NOT NULL DEFAULT 0,
  planned_cards  INTEGER NOT NULL DEFAULT 0,
  done_cards     INTEGER NOT NULL DEFAULT 0,
  carried_cards  INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE board_results ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS board_results_account ON board_results;
CREATE POLICY board_results_account ON board_results
  USING (account_id = current_setting('app.current_account')::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account')::BIGINT);

GRANT SELECT, INSERT, UPDATE, DELETE ON board_results TO avateam_app;

COMMENT ON TABLE board_results IS
  'Итог закрытого спринта — снимок на момент закрытия, не пересчитывается';

-- section: 0073_dev_wiki
CREATE TABLE IF NOT EXISTS dev_wiki_pages (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL,
  title      TEXT   NOT NULL,
  blocks     JSONB  NOT NULL DEFAULT '[]'::jsonb,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by BIGINT
);

CREATE INDEX IF NOT EXISTS idx_dev_wiki_account ON dev_wiki_pages (account_id, position, id);

ALTER TABLE dev_wiki_pages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dev_wiki_account ON dev_wiki_pages;
CREATE POLICY dev_wiki_account ON dev_wiki_pages
  USING (account_id = current_setting('app.current_account')::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account')::BIGINT);

GRANT SELECT, INSERT, UPDATE, DELETE ON dev_wiki_pages TO avateam_app;

COMMENT ON COLUMN dev_wiki_pages.blocks IS
  'Блоки страницы: {type:"text",html} и {type:"board",boardId,view} — живые считаются при открытии';

-- section: 0074_user_sections
ALTER TABLE users ADD COLUMN IF NOT EXISTS sections JSONB;

COMMENT ON COLUMN users.sections IS
  'NULL — все разделы; массив ключей — только эти (overview, mail, type:task, …)';

-- section: 0075_signup_requests
CREATE TABLE IF NOT EXISTS signup_requests (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id      BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  login           TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  name            TEXT NOT NULL,
  surname         TEXT NOT NULL DEFAULT '',
  email           TEXT,
  comment         TEXT,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  decided_at      TIMESTAMPTZ,
  reject_reason   TEXT,
  created_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS signup_requests_account_status
  ON signup_requests (account_id, status);

CREATE UNIQUE INDEX IF NOT EXISTS signup_requests_pending_login
  ON signup_requests (lower(login)) WHERE status = 'pending';

-- section: 0076_bug_reports
CREATE TABLE IF NOT EXISTS bug_reports (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reporter_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assignee_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  description   TEXT NOT NULL DEFAULT '',
  diagnostics   JSONB NOT NULL DEFAULT '{}',
  screenshot    TEXT,          -- data:image/jpeg;base64,… либо NULL, если снимок не удался
  resolved_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  resolved_at   TIMESTAMPTZ,
  resolution_comment TEXT,     -- что сделали; попадает в уведомление репортёру
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bug_reports_account_status
  ON bug_reports (account_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS account_settings (
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, key)
);

-- section: 0077_wiki_created_by
ALTER TABLE dev_wiki_pages
  ADD COLUMN IF NOT EXISTS created_by bigint REFERENCES users(id) ON DELETE SET NULL;

UPDATE dev_wiki_pages SET created_by = updated_by WHERE created_by IS NULL;

-- section: 0078_board_results_goal
ALTER TABLE board_results ADD COLUMN IF NOT EXISTS goal_achieved boolean;

-- section: 0079_wiki_tree
ALTER TABLE dev_wiki_pages
  ADD COLUMN IF NOT EXISTS parent_id bigint REFERENCES dev_wiki_pages(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_dev_wiki_parent ON dev_wiki_pages(parent_id);

-- section: 0080_mail_outbox
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'email_messages'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%folder%';
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE email_messages DROP CONSTRAINT %I', c);
  END IF;
END $$;

ALTER TABLE email_messages ADD CONSTRAINT email_messages_folder_check
  CHECK (folder = ANY (ARRAY['inbox'::text, 'sent'::text, 'drafts'::text,
                             'archive'::text, 'trash'::text, 'outbox'::text]));

ALTER TABLE email_messages
  ADD COLUMN IF NOT EXISTS send_error text,
  ADD COLUMN IF NOT EXISTS send_attempts int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_send_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_email_outbox_due
  ON email_messages (next_send_at) WHERE folder = 'outbox';

-- section: 0081_finance
CREATE TABLE IF NOT EXISTS fin_accounts (
  planfact_id   bigint PRIMARY KEY,
  title         text NOT NULL DEFAULT '',
  account_type  text,                 -- Card / Cash / Deposit / ...
  currency      text,                 -- RUB, ...
  remainder     numeric NOT NULL DEFAULT 0,   -- текущий остаток
  company       text,                 -- юрлицо-владелец счёта
  active        boolean NOT NULL DEFAULT true,
  synced_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fin_categories (
  planfact_id       bigint PRIMARY KEY,
  title             text NOT NULL DEFAULT '',
  activity_type     text,             -- Operating / Investing / Financial
  category_type     text,             -- Income / Outcome / ...
  parent_planfact_id bigint,
  synced_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fin_operations (
  planfact_id     bigint PRIMARY KEY,
  op_type         text NOT NULL,      -- Income / Outcome / Move
  op_date         date NOT NULL,
  value           numeric NOT NULL DEFAULT 0,   -- в валюте учёта
  account_id      bigint,             -- fin_accounts.planfact_id (денорм. заголовок ниже)
  account_title   text,
  category_id     bigint,             -- fin_categories.planfact_id
  category_title  text,
  activity_type   text,
  contragent      text,
  comment         text,
  synced_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fin_ops_date ON fin_operations(op_date);
CREATE INDEX IF NOT EXISTS idx_fin_ops_type_date ON fin_operations(op_type, op_date);
CREATE INDEX IF NOT EXISTS idx_fin_ops_category ON fin_operations(category_id);

CREATE TABLE IF NOT EXISTS fin_sync_state (
  id             int PRIMARY KEY DEFAULT 1,
  last_synced_at timestamptz,
  last_error     text,
  accounts_count int NOT NULL DEFAULT 0,
  operations_count int NOT NULL DEFAULT 0,
  CONSTRAINT fin_sync_singleton CHECK (id = 1)
);
INSERT INTO fin_sync_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- section: 0081_report_metrics
CREATE TABLE IF NOT EXISTS report_metrics (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id      BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  object_type_key TEXT,
  config          JSONB NOT NULL DEFAULT '{}',
  created_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, name)
);

CREATE INDEX IF NOT EXISTS idx_report_metrics_account
  ON report_metrics (account_id, object_type_key, id);

-- section: 0082_report_subscriptions
CREATE TABLE IF NOT EXISTS report_subscriptions (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  report_id    BIGINT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  recipients   TEXT[] NOT NULL,
  schedule     JSONB NOT NULL,          -- {freq: daily|weekly|monthly, interval: N}
  next_run_at  TIMESTAMPTZ NOT NULL,
  last_run_at  TIMESTAMPTZ,
  last_error   TEXT,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_report_subs_due
  ON report_subscriptions (next_run_at)
  WHERE is_active;

CREATE INDEX IF NOT EXISTS idx_report_subs_account
  ON report_subscriptions (account_id, report_id);

-- section: 0083_default_team_invariant
UPDATE teams t
   SET is_default = FALSE
 WHERE t.is_default
   AND t.id <> (
     SELECT MIN(x.id) FROM teams x WHERE x.account_id = t.account_id AND x.is_default
   );

INSERT INTO teams (account_id, name, is_default)
SELECT a.id, 'Основная команда', TRUE FROM accounts a
 WHERE NOT EXISTS (SELECT 1 FROM teams t WHERE t.account_id = a.id AND t.is_default)
ON CONFLICT (account_id, name) DO UPDATE SET is_default = TRUE;

INSERT INTO team_members (team_id, user_id)
SELECT t.id, u.id FROM users u
  JOIN teams t ON t.account_id = u.account_id AND t.is_default
 WHERE u.type = 'user'
ON CONFLICT DO NOTHING;

UPDATE records r
   SET team_id = t.id
  FROM teams t
 WHERE t.account_id = r.account_id AND t.is_default AND r.team_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS teams_one_default_per_account
  ON teams (account_id)
  WHERE is_default;

-- section: 0084_dashboards
CREATE TABLE IF NOT EXISTS dashboards (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, name)
);

CREATE TABLE IF NOT EXISTS dashboard_items (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dashboard_id BIGINT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  report_id    BIGINT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL DEFAULT 0,
  width        SMALLINT NOT NULL DEFAULT 1 CHECK (width IN (1, 2)),
  UNIQUE (dashboard_id, report_id)
);

CREATE INDEX IF NOT EXISTS idx_dashboard_items_board
  ON dashboard_items (dashboard_id, position, id);

-- section: 0085_calendar_sync_status
ALTER TABLE calendar_accounts
  ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error   TEXT;

-- section: 0086_status_outcome
ALTER TABLE statuses
  ADD COLUMN IF NOT EXISTS outcome TEXT;

ALTER TABLE statuses DROP CONSTRAINT IF EXISTS statuses_outcome_check;
ALTER TABLE statuses
  ADD CONSTRAINT statuses_outcome_check CHECK (outcome IS NULL OR outcome IN ('won', 'lost'));

UPDATE statuses SET outcome = key
 WHERE outcome IS NULL AND key IN ('won', 'lost');

-- section: 0087_binding_auto_reply
CREATE TABLE IF NOT EXISTS email_binding_auto_replies (
  binding_id BIGINT      NOT NULL REFERENCES email_bindings(id) ON DELETE CASCADE,
  sender     TEXT        NOT NULL,
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (binding_id, sender)
);

-- section: 0088_account_timezone
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS timezone TEXT;

UPDATE accounts SET timezone = current_setting('TIMEZONE') WHERE timezone IS NULL;

ALTER TABLE accounts
  ALTER COLUMN timezone SET DEFAULT 'UTC',
  ALTER COLUMN timezone SET NOT NULL;

-- section: 0089_finance_parts
ALTER TABLE fin_accounts ADD COLUMN IF NOT EXISTS starting_remainder numeric NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS fin_operation_parts (
  part_id        bigint PRIMARY KEY,
  operation_id   bigint NOT NULL,
  op_type        text NOT NULL,       -- Income / Outcome (тип родительской операции)
  op_date        date NOT NULL,
  category_id    bigint,
  category_title text,
  activity_type  text,                -- Operating / Investing / Financial
  category_type  text,                -- Income / Outcome / Assets (переводы) / ...
  value          numeric NOT NULL DEFAULT 0,
  synced_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fin_parts_type_date ON fin_operation_parts(op_type, op_date);
CREATE INDEX IF NOT EXISTS idx_fin_parts_cat ON fin_operation_parts(category_title);

-- section: 0090_helpdesk
DO $$
DECLARE
  acc RECORD;
  ss_id bigint;
  ot_id bigint;
BEGIN
  FOR acc IN SELECT id FROM accounts LOOP
    IF EXISTS (SELECT 1 FROM object_types WHERE account_id = acc.id AND key = 'ticket') THEN
      CONTINUE;
    END IF;

    INSERT INTO status_sets (account_id, name) VALUES (acc.id, 'Обращения') RETURNING id INTO ss_id;

    INSERT INTO statuses (status_set_id, key, name, color, is_initial, position,
                          time_limit_minutes, deadline_monitor, active, outcome)
    VALUES
      (ss_id, 'new',         'Новое',        '#3d85c6', true,  0, 60,   true,  true,  NULL),
      (ss_id, 'in_progress', 'В работе',     '#f0ad4e', false, 1, 240,  true,  true,  NULL),
      (ss_id, 'waiting',     'Ждёт клиента', '#9b59b6', false, 2, NULL,  false, true,  NULL),
      (ss_id, 'resolved',    'Решено',       '#5cb85c', false, 3, NULL,  false, false, NULL),
      (ss_id, 'closed',      'Закрыто',      '#7f7f7f', false, 4, NULL,  false, false, NULL);

    INSERT INTO object_types (account_id, key, name, base, icon, status_set_id, position)
    VALUES (acc.id, 'ticket', 'Обращение', 'task', 'LifeBuoy', ss_id, 100)
    RETURNING id INTO ot_id;

    INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
    VALUES
      (acc.id, ot_id, 'channel',  'Канал',        'list',
       '{"values":["Telegram","WhatsApp","MAX","E-mail","Внутренний"]}'::jsonb, 'Обращение', 0),
      (acc.id, ot_id, 'slaLevel', 'Уровень SLA',  'list',
       '{"values":["Приоритетный","Стандартный","Базовый"]}'::jsonb, 'Обращение', 1);
  END LOOP;
END $$;

-- section: 0092_wiki_folders
ALTER TABLE dev_wiki_pages
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'page';

ALTER TABLE dev_wiki_pages DROP CONSTRAINT IF EXISTS dev_wiki_pages_kind_check;
ALTER TABLE dev_wiki_pages
  ADD CONSTRAINT dev_wiki_pages_kind_check CHECK (kind IN ('page', 'folder'));

COMMENT ON COLUMN dev_wiki_pages.kind IS
  'page — статья с блоками; folder — папка: контейнер для страниц и папок';

-- section: 0093_wiki_images
CREATE TABLE IF NOT EXISTS dev_wiki_images (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL,
  page_id     BIGINT NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  filename    TEXT   NOT NULL,
  mime_type   TEXT,
  size_bytes  BIGINT,
  storage_key TEXT   NOT NULL,
  sha256      TEXT   NOT NULL,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (page_id, sha256)
);

CREATE INDEX IF NOT EXISTS idx_dev_wiki_images_key ON dev_wiki_images (account_id, sha256);

ALTER TABLE dev_wiki_images ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dev_wiki_images_account ON dev_wiki_images;
CREATE POLICY dev_wiki_images_account ON dev_wiki_images
  USING (account_id = current_setting('app.current_account')::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account')::BIGINT);

GRANT SELECT, INSERT, UPDATE, DELETE ON dev_wiki_images TO avateam_app;

-- section: 0094_user_kind_agent
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_kind_check;
ALTER TABLE users
  ADD CONSTRAINT users_kind_check CHECK (kind IN ('staff', 'client', 'agent'));

COMMENT ON COLUMN users.kind IS
  'staff — сотрудник; client — внешний пользователь с личным кабинетом; agent — программный исполнитель (Claude Code и подобные).';

DROP INDEX IF EXISTS idx_users_external;
ALTER TABLE users DROP COLUMN IF EXISTS is_staff;
ALTER TABLE users
  ADD COLUMN is_staff BOOLEAN GENERATED ALWAYS AS (kind <> 'client') STORED;

COMMENT ON COLUMN users.is_staff IS
  'Производное от kind: TRUE для сотрудника и агента, FALSE для клиента. Задавать напрямую нельзя — меняйте kind.';

CREATE INDEX IF NOT EXISTS idx_users_external
  ON users (account_id) WHERE NOT is_staff;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_client_role_chk;
ALTER TABLE users
  ADD CONSTRAINT users_client_role_chk CHECK (kind <> 'client' OR role = 'member');

ALTER TABLE users ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN users.description IS
  'Свободное описание: чем занимается человек или что поручают агенту.';

ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_owner_id INTEGER
  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_host TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS agent_model TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN users.agent_owner_id IS
  'Человек, отвечающий за действия агента. NULL — ответственный не назначен.';
COMMENT ON COLUMN users.agent_host IS
  'Где физически живёт агент: машина или сервер, с которого он работает.';
COMMENT ON COLUMN users.agent_model IS
  'На чём работает: среда и модель, например «Claude Code, Opus».';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_agent_fields_chk;
ALTER TABLE users
  ADD CONSTRAINT users_agent_fields_chk CHECK (
    kind = 'agent'
    OR (agent_owner_id IS NULL AND agent_host = '' AND agent_model = '')
  );

CREATE INDEX IF NOT EXISTS idx_users_agents ON users (account_id) WHERE kind = 'agent';

-- section: 0095_time_entries_spent_on
ALTER TABLE time_entries
  ADD COLUMN IF NOT EXISTS spent_on DATE;

UPDATE time_entries SET spent_on = created_at::date WHERE spent_on IS NULL;

ALTER TABLE time_entries
  ALTER COLUMN spent_on SET DEFAULT CURRENT_DATE,
  ALTER COLUMN spent_on SET NOT NULL;

COMMENT ON COLUMN time_entries.spent_on IS
  'День, за который засчитано время (не день внесения). Отчёты считают по нему.';

ALTER TABLE time_entries
  ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

UPDATE time_entries SET created_by = user_id WHERE created_by IS NULL;

COMMENT ON COLUMN time_entries.created_by IS
  'Кто внёс запись. Отличается от user_id, когда время фиксируют за коллегу.';

CREATE INDEX IF NOT EXISTS idx_time_entries_spent_on ON time_entries (account_id, spent_on);

-- section: 0096_user_ui_prefs
CREATE TABLE IF NOT EXISTS user_ui_prefs (
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prefs      JSONB  NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id)
);

COMMENT ON TABLE user_ui_prefs IS
  'Настройки интерфейса пользователя (тема, акцент, порядок разделов, команда).';

ALTER TABLE user_ui_prefs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_ui_prefs_isolation ON user_ui_prefs;
CREATE POLICY user_ui_prefs_isolation ON user_ui_prefs
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

-- section: 0097_contact_requisites
INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, v.key, v.name, v.type, v.options::jsonb, 'Реквизиты',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + v.ord
  FROM object_types ot
  CROSS JOIN (VALUES
    ('inn',            'ИНН',                 'string',   '{}',                                                                                       1),
    ('kpp',            'КПП',                 'string',   '{}',                                                                                       2),
    ('ogrn',           'ОГРН',                'string',   '{}',                                                                                       3),
    ('legal_name',     'Полное наименование', 'text',     '{}',                                                                                       4),
    ('legal_address',  'Юридический адрес',   'text',     '{}',                                                                                       5),
    ('ceo',            'Руководитель',        'string',   '{}',                                                                                       6),
    ('party_status',   'Статус в ЕГРЮЛ',      'list',     '{"values":["Действующая","Ликвидируется","Ликвидирована","Банкротство","Реорганизуется"]}', 7),
    ('bank_bik',       'БИК банка',           'string',   '{}',                                                                                       8),
    ('bank_name',      'Банк',                'string',   '{}',                                                                                       9),
    ('bank_account',   'Расчётный счёт',      'string',   '{}',                                                                                      10),
    ('bank_corr',      'Корр. счёт',          'string',   '{}',                                                                                      11)
  ) AS v(key, name, type, options, ord)
 WHERE ot.key = 'contact'
   AND NOT EXISTS (
     SELECT 1 FROM fields f WHERE f.object_type_id = ot.id AND f.key = v.key
   );

-- section: 0098_record_actions_indexes
CREATE INDEX IF NOT EXISTS idx_record_actions_created_at
  ON record_actions (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_record_actions_record_created
  ON record_actions (record_id, created_at DESC);

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_record_actions_text_trgm
  ON record_actions USING gin (text gin_trgm_ops);

-- section: 0099_record_agent_usage
CREATE TABLE IF NOT EXISTS record_agent_usage (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id   bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  agent_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tokens_in   bigint NOT NULL DEFAULT 0 CHECK (tokens_in  >= 0),
  tokens_out  bigint NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  model       text   NOT NULL DEFAULT '',
  note        text   NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT record_agent_usage_not_empty CHECK (tokens_in + tokens_out > 0)
);

CREATE INDEX IF NOT EXISTS idx_agent_usage_record
  ON record_agent_usage (record_id, created_at DESC);

ALTER TABLE record_agent_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE record_agent_usage FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_isolation ON record_agent_usage;
CREATE POLICY account_isolation ON record_agent_usage
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

-- section: 0100_agent_usage_cached
ALTER TABLE record_agent_usage
  ADD COLUMN IF NOT EXISTS tokens_cached bigint NOT NULL DEFAULT 0
    CHECK (tokens_cached >= 0);

ALTER TABLE record_agent_usage DROP CONSTRAINT IF EXISTS record_agent_usage_not_empty;
ALTER TABLE record_agent_usage
  ADD CONSTRAINT record_agent_usage_not_empty
  CHECK (tokens_in + tokens_out + tokens_cached > 0);

-- section: 0101_drop_directory_entries
DROP TABLE IF EXISTS directory_entries;

-- section: 0102_auth_audit_details
ALTER TABLE auth_audit ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}'::jsonb;

-- section: 0103_drop_unused
DROP TABLE IF EXISTS planfix_status_backfill;
DROP TABLE IF EXISTS planfix_status_map;

ALTER TABLE boards DROP COLUMN IF EXISTS is_private;
ALTER TABLE outbox DROP COLUMN IF EXISTS locked_at;

-- section: 0104_tags
CREATE TABLE IF NOT EXISTS tags (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name       TEXT   NOT NULL,
  color      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, name)
);

CREATE INDEX IF NOT EXISTS idx_tags_account ON tags (account_id, name);

ALTER TABLE tags ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tags_account ON tags;
CREATE POLICY tags_account ON tags
  USING (account_id = current_setting('app.current_account', true)::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account', true)::BIGINT);
GRANT SELECT, INSERT, UPDATE, DELETE ON tags TO avateam_app;

INSERT INTO tags (account_id, name)
SELECT r.account_id, t
  FROM records r, jsonb_array_elements_text(r.data->'tags') t
 WHERE r.data ? 'tags' AND btrim(t) <> ''
 GROUP BY r.account_id, t
ON CONFLICT (account_id, name) DO NOTHING;

-- section: 0105_board_project_link
DO $$
DECLARE
  acc RECORD;
  b RECORD;
  ot_id bigint;
  init_status bigint;
  proj_title text;
  short_name text;
  proj_id bigint;
BEGIN
  FOR acc IN SELECT id FROM accounts LOOP
    SELECT id INTO ot_id FROM object_types
     WHERE account_id = acc.id AND key = 'project' LIMIT 1;
    CONTINUE WHEN ot_id IS NULL;

    SELECT s.id INTO init_status
      FROM statuses s
      JOIN status_sets ss ON ss.id = s.status_set_id
      JOIN object_types t ON t.status_set_id = ss.id
     WHERE t.id = ot_id AND s.is_initial
     LIMIT 1;

    FOR b IN
      SELECT id, name, project_id
        FROM boards
       WHERE account_id = acc.id AND position(' · ' IN name) > 1
    LOOP
      proj_title := btrim(split_part(b.name, ' · ', 1));
      short_name := btrim(substring(b.name FROM position(' · ' IN b.name) + 3));
      CONTINUE WHEN short_name = '';

      proj_id := b.project_id;
      IF proj_id IS NULL THEN
        SELECT r.id INTO proj_id
          FROM records r
         WHERE r.account_id = acc.id AND r.object_type_id = ot_id
           AND lower(btrim(r.title)) = lower(proj_title)
         ORDER BY r.id
         LIMIT 1;
      END IF;

      IF proj_id IS NULL THEN
        INSERT INTO records (account_id, object_type_id, title, status_id, data)
        VALUES (acc.id, ot_id, proj_title, init_status, '{}'::jsonb)
        RETURNING id INTO proj_id;
      END IF;

      UPDATE boards
         SET project_id = proj_id, name = short_name, updated_at = now()
       WHERE id = b.id;
    END LOOP;
  END LOOP;
END $$;

-- section: 0106_records_soft_delete
ALTER TABLE records
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

COMMENT ON COLUMN records.deleted_at IS
  'NULL — запись активна. Иначе — момент попадания в корзину; выборки по умолчанию '
  'обязаны исключать такие строки (buildSearchWhere, listRecords, getRecord). '
  'Воркер физически удаляет строки старше 30 дней.';

CREATE INDEX IF NOT EXISTS idx_records_deleted_at
  ON records (deleted_at) WHERE deleted_at IS NOT NULL;

-- section: 0107_fulltext_search
ALTER TABLE records ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('russian', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('russian', coalesce(data::text, '')), 'B')
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_records_search_vector
  ON records USING GIN (search_vector);

COMMENT ON COLUMN records.search_vector IS
  'Полнотекстовый индекс title (вес A) + data (вес B), see search.ts. GENERATED — не заполнять руками.';

ALTER TABLE record_actions ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector('russian', coalesce(text, ''))) STORED;

CREATE INDEX IF NOT EXISTS idx_record_actions_search_vector
  ON record_actions USING GIN (search_vector)
  WHERE is_deleted = false;

COMMENT ON COLUMN record_actions.search_vector IS
  'Полнотекстовый индекс text ленты/комментариев, see search.ts. GENERATED — не заполнять руками.';

-- section: 0108_telegram_notifications
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT,
  ADD COLUMN IF NOT EXISTS telegram_link_code TEXT,
  ADD COLUMN IF NOT EXISTS telegram_link_code_expires_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_chat_id
  ON users (telegram_chat_id) WHERE telegram_chat_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_link_code
  ON users (telegram_link_code) WHERE telegram_link_code IS NOT NULL;

COMMENT ON COLUMN users.telegram_chat_id IS
  'chat.id Telegram, привязанный кодом. NULL — не привязан, notify()/notifyMany() в Telegram не дублируют.';

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS telegram_sent_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_notifications_telegram_pending
  ON notifications (id)
  WHERE telegram_sent_at IS NULL;

-- section: 0109_ai_chats
CREATE TABLE IF NOT EXISTS ai_chats (
  id         BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_chats_user_idx
  ON ai_chats (account_id, user_id, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS ai_chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  chat_id    BIGINT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content    TEXT NOT NULL DEFAULT '',
  actions    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_chat_messages_chat_idx
  ON ai_chat_messages (chat_id, id);

COMMENT ON TABLE ai_chats IS 'Разговоры с ассистентом. Личные: один человек — свои разговоры.';
COMMENT ON TABLE ai_chat_messages IS 'Сообщения разговора: вопрос человека и ответ ассистента с предложенными действиями.';

ALTER TABLE ai_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_chats_isolation ON ai_chats;
CREATE POLICY ai_chats_isolation ON ai_chats
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DROP POLICY IF EXISTS ai_chat_messages_isolation ON ai_chat_messages;
CREATE POLICY ai_chat_messages_isolation ON ai_chat_messages
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

-- section: 0110_wiki_attachments
CREATE TABLE IF NOT EXISTS dev_wiki_attachments (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL,
  page_id     BIGINT NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  filename    TEXT   NOT NULL,
  mime_type   TEXT,
  size_bytes  BIGINT,
  storage_key TEXT   NOT NULL,
  sha256      TEXT   NOT NULL,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (page_id, sha256)
);

CREATE INDEX IF NOT EXISTS idx_dev_wiki_attachments_key
  ON dev_wiki_attachments (account_id, sha256);

ALTER TABLE dev_wiki_attachments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dev_wiki_attachments_account ON dev_wiki_attachments;
CREATE POLICY dev_wiki_attachments_account ON dev_wiki_attachments
  USING (account_id = current_setting('app.current_account')::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account')::BIGINT);

GRANT SELECT, INSERT, UPDATE, DELETE ON dev_wiki_attachments TO avateam_app;

-- section: 0111_wiki_icon_archive_favorites
ALTER TABLE dev_wiki_pages ADD COLUMN IF NOT EXISTS icon JSONB;

ALTER TABLE dev_wiki_pages ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_archived
  ON dev_wiki_pages (account_id, archived_at);

CREATE TABLE IF NOT EXISTS dev_wiki_favorites (
  account_id BIGINT NOT NULL,
  page_id    BIGINT NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (page_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_dev_wiki_favorites_user
  ON dev_wiki_favorites (account_id, user_id);

ALTER TABLE dev_wiki_favorites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dev_wiki_favorites_account ON dev_wiki_favorites;
CREATE POLICY dev_wiki_favorites_account ON dev_wiki_favorites
  USING (account_id = current_setting('app.current_account')::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account')::BIGINT);

GRANT SELECT, INSERT, UPDATE, DELETE ON dev_wiki_favorites TO avateam_app;

-- section: 0112_ai_chat_references
ALTER TABLE ai_chat_messages
  ADD COLUMN IF NOT EXISTS refs JSONB;

COMMENT ON COLUMN ai_chat_messages.refs IS
  'Записи, которых ассистент касался, отвечая: [{id,title,objectTypeKey,statusName}].';

-- section: 0113_bug_report_files_comments
CREATE TABLE IF NOT EXISTS bug_report_files (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  report_id   BIGINT NOT NULL REFERENCES bug_reports(id) ON DELETE CASCADE,
  filename    TEXT   NOT NULL,
  mime_type   TEXT,
  size_bytes  BIGINT,
  storage_key TEXT   NOT NULL,
  sha256      TEXT   NOT NULL,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (report_id, sha256)
);

CREATE INDEX IF NOT EXISTS bug_report_files_report
  ON bug_report_files (report_id, id);

CREATE TABLE IF NOT EXISTS bug_report_comments (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  report_id  BIGINT NOT NULL REFERENCES bug_reports(id) ON DELETE CASCADE,
  author_id  BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT   NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bug_report_comments_report
  ON bug_report_comments (report_id, created_at);

ALTER TABLE bug_report_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE bug_report_comments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bug_report_files_account ON bug_report_files;
CREATE POLICY bug_report_files_account ON bug_report_files
  USING (account_id = current_setting('app.current_account')::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account')::BIGINT);

DROP POLICY IF EXISTS bug_report_comments_account ON bug_report_comments;
CREATE POLICY bug_report_comments_account ON bug_report_comments
  USING (account_id = current_setting('app.current_account')::BIGINT)
  WITH CHECK (account_id = current_setting('app.current_account')::BIGINT);

GRANT SELECT, INSERT, UPDATE, DELETE ON bug_report_files TO avateam_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON bug_report_comments TO avateam_app;

-- section: 0114_imap_uid_validity
ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS uid_validity    BIGINT,
  ADD COLUMN IF NOT EXISTS last_success_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_inbound_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fail_streak     INTEGER NOT NULL DEFAULT 0;

UPDATE email_imap_accounts
   SET last_success_at = last_sync_at
 WHERE last_success_at IS NULL AND last_error IS NULL AND last_sync_at IS NOT NULL;

-- section: 0115_board_move_on_status
ALTER TABLE boards
  ADD COLUMN IF NOT EXISTS move_on_status BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN boards.move_on_status IS
  'Двигать карточку при смене статуса записи в колонку с этим статусом (жучок №55)';

-- section: 0116_mail_spam_folder
ALTER TABLE email_messages DROP CONSTRAINT IF EXISTS email_messages_folder_check;
ALTER TABLE email_messages ADD CONSTRAINT email_messages_folder_check
  CHECK (folder IN ('inbox', 'sent', 'drafts', 'archive', 'trash', 'outbox', 'spam'));

ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS spam_folder text,
  ADD COLUMN IF NOT EXISTS spam_last_uid bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS spam_uid_validity bigint;

-- section: 0117_mail_rule_personal_shelves
ALTER TABLE mail_rules ALTER COLUMN category DROP NOT NULL;
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS label_id bigint REFERENCES email_labels(id) ON DELETE CASCADE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mail_rules_target_check') THEN
    ALTER TABLE mail_rules ADD CONSTRAINT mail_rules_target_check
      CHECK ((category IS NOT NULL AND label_id IS NULL) OR (category IS NULL AND label_id IS NOT NULL));
  END IF;
END $$;

-- section: 0118_mail_client_shelf
CREATE INDEX IF NOT EXISTS records_client_email_idx
  ON records (account_id, lower(btrim(data->>'email')))
  WHERE deleted_at IS NULL
    AND coalesce(nullif(lower(btrim(data->>'group')), ''), 'клиент') = 'клиент';

-- section: 0119_counterparties
INSERT INTO object_types(account_id,key,name,base,icon,status_set_id,position)
SELECT account_id,'counterparty','Контрагент','contact','Building2',status_set_id,position+1
FROM object_types WHERE key='contact'
ON CONFLICT(account_id,key) DO NOTHING;

INSERT INTO fields(account_id,object_type_id,key,name,type,options,set_name,position,access)
SELECT f.account_id,cp.id,f.key,f.name,f.type,f.options,f.set_name,f.position,f.access
FROM fields f JOIN object_types ct ON ct.id=f.object_type_id AND ct.key='contact'
JOIN object_types cp ON cp.account_id=ct.account_id AND cp.key='counterparty'
ON CONFLICT(object_type_id,key) DO NOTHING;

INSERT INTO object_permissions(account_id,object_type_id,role,can_view,can_create,can_edit,can_delete,row_scope)
SELECT p.account_id,cp.id,p.role,p.can_view,p.can_create,p.can_edit,p.can_delete,p.row_scope
FROM object_permissions p JOIN object_types ct ON ct.id=p.object_type_id AND ct.key='contact'
JOIN object_types cp ON cp.account_id=ct.account_id AND cp.key='counterparty'
ON CONFLICT(object_type_id,role) DO NOTHING;

INSERT INTO fields(account_id,object_type_id,key,name,type,set_name,position)
SELECT ot.account_id,ot.id,v.key,v.name,'text','Данные организации',v.pos
FROM object_types ot CROSS JOIN (VALUES
 ('emails','Все email',101),('phones','Все телефоны',102),
 ('address','Адрес из исходной базы',103),('postal_address','Почтовый адрес',104),
 ('actual_address','Фактический адрес',105),('okved','ОКВЭД',106),
 ('okpo','ОКПО',107),('opf','Организационно-правовая форма',108),
 ('registration_date','Дата регистрации',109),('dadata_checked_at','Проверено в DaData',110),
 ('enrichment_status','Заполнение реквизитов',111)
) v(key,name,pos) WHERE ot.key='counterparty'
ON CONFLICT(object_type_id,key) DO NOTHING;

INSERT INTO fields(account_id,object_type_id,key,name,type,set_name,position)
SELECT ot.account_id,ot.id,v.key,v.name,'text','Общий',v.pos
FROM object_types ot CROSS JOIN (VALUES ('address','Адрес',103),('emails','Все email',104),('phones','Все телефоны',105)) v(key,name,pos)
WHERE ot.key='contact'
ON CONFLICT(object_type_id,key) DO NOTHING;

CREATE INDEX IF NOT EXISTS records_counterparty_active_idx
ON records(account_id,counterparty_id) WHERE deleted_at IS NULL;

UPDATE fields f SET options='{"values":["Компания","ИП"]}'::jsonb
FROM object_types ot WHERE ot.id=f.object_type_id AND ot.key='counterparty' AND f.key='kind';

INSERT INTO field_permissions(account_id,object_type_id,field_key,role,can_view,can_edit)
SELECT p.account_id,cp.id,p.field_key,p.role,p.can_view,p.can_edit
FROM field_permissions p JOIN object_types ct ON ct.id=p.object_type_id AND ct.key='contact'
JOIN object_types cp ON cp.account_id=ct.account_id AND cp.key='counterparty'
ON CONFLICT(account_id,object_type_id,field_key,role) DO NOTHING;
INSERT INTO field_permissions(account_id,object_type_id,field_key,role,can_view,can_edit)
SELECT DISTINCT p.account_id,p.object_type_id,'_dadata',p.role,false,false
FROM field_permissions p JOIN object_types ot ON ot.id=p.object_type_id
WHERE ot.key='counterparty' AND NOT p.can_view
ON CONFLICT(account_id,object_type_id,field_key,role) DO NOTHING;

-- section: 0120_user_activity
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at timestamptz;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_active_at timestamptz;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS activity_context text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS activity_context_at timestamptz;
CREATE TABLE IF NOT EXISTS user_activity_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id bigint REFERENCES sessions(id) ON DELETE SET NULL,
  view_key text NOT NULL,
  record_id bigint,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_activity_user_time ON user_activity_events(account_id,user_id,occurred_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS domain_events_actor_time ON domain_events(account_id,actor_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS auth_audit_account_login_time ON auth_audit(account_id,lower(login),created_at DESC);
CREATE INDEX IF NOT EXISTS sessions_account_user ON sessions(account_id,user_id);
ALTER TABLE user_activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_activity_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_activity_isolation ON user_activity_events;
CREATE POLICY user_activity_isolation ON user_activity_events
 USING (account_id=current_setting('app.current_account',true)::bigint)
 WITH CHECK (account_id=current_setting('app.current_account',true)::bigint);
GRANT SELECT,INSERT,UPDATE,DELETE ON user_activity_events TO avateam_app;
GRANT USAGE,SELECT ON SEQUENCE user_activity_events_id_seq TO avateam_app;

-- section: 0121_project_visibility
CREATE TABLE IF NOT EXISTS project_access (
  project_id bigint PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_id bigint REFERENCES users(id),
  mode text NOT NULL CHECK (mode IN ('all', 'private', 'selected')),
  CONSTRAINT project_access_closed_owner CHECK (mode = 'all' OR owner_id IS NOT NULL),
  UNIQUE (project_id, account_id)
);
CREATE TABLE IF NOT EXISTS project_access_users (
  project_id bigint NOT NULL,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (project_id, account_id) REFERENCES project_access(project_id, account_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS project_access_account ON project_access(account_id);
CREATE INDEX IF NOT EXISTS project_access_users_user ON project_access_users(account_id, user_id, project_id);
CREATE INDEX IF NOT EXISTS project_access_owner ON project_access(owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS project_access_users_recipient ON project_access_users(user_id, project_id);
CREATE INDEX IF NOT EXISTS records_project_access_idx ON records(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS boards_project_access_idx ON boards(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS record_locations_board_access_idx ON record_locations(board_id, record_id);

CREATE OR REPLACE FUNCTION check_project_access_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    RAISE EXCEPTION 'Project access owner is immutable';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.project_id IS DISTINCT FROM OLD.project_id) THEN
    RAISE EXCEPTION 'Project access identity is immutable';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
    WHERE r.id = NEW.project_id AND r.account_id = NEW.account_id AND ot.key = 'project'
  ) THEN
    RAISE EXCEPTION 'Project access requires a project in the same account';
  END IF;
  IF NEW.owner_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_id AND account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'Project access owner belongs to another account';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS project_access_owner_guard ON project_access;
CREATE TRIGGER project_access_owner_guard BEFORE INSERT OR UPDATE ON project_access
FOR EACH ROW EXECUTE FUNCTION check_project_access_owner();

CREATE OR REPLACE FUNCTION check_project_access_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.user_id AND account_id = NEW.account_id
      AND status = 'active' AND kind = 'staff' AND type = 'user'
  ) THEN
    RAISE EXCEPTION 'Project access recipient must be active staff of the same account';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS project_access_user_guard ON project_access_users;
CREATE TRIGGER project_access_user_guard BEFORE INSERT OR UPDATE ON project_access_users
FOR EACH ROW EXECUTE FUNCTION check_project_access_user();

ALTER TABLE project_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_access FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS project_access_isolation ON project_access;
CREATE POLICY project_access_isolation ON project_access
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);
ALTER TABLE project_access_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_access_users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS project_access_users_isolation ON project_access_users;
CREATE POLICY project_access_users_isolation ON project_access_users
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON project_access, project_access_users TO avateam_app;

-- section: 0122_calendar_suggestion_states
CREATE TABLE IF NOT EXISTS calendar_suggestion_states (
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('mail', 'record', 'comment')),
  source_id BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'dismissed')),
  event_id BIGINT REFERENCES calendar_events(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id, source_kind, source_id)
);

ALTER TABLE calendar_suggestion_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_suggestion_states FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS calendar_suggestion_states_isolation ON calendar_suggestion_states;
CREATE POLICY calendar_suggestion_states_isolation ON calendar_suggestion_states
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_suggestion_states TO avateam_app;

-- section: 0123_user_timezone
ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone varchar(100);

-- section: 0124_document_workflows
CREATE TABLE IF NOT EXISTS document_workflow_cases (
  record_id BIGINT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  amount NUMERIC(18,2) CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB',
  contact_id BIGINT REFERENCES records(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  payment_terms TEXT NOT NULL DEFAULT '',
  planned_due_at DATE,
  actual_completed_at DATE,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS document_workflow_external_documents (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  source_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('contract','invoice','payment')),
  external_id TEXT NOT NULL,
  external_contract_id TEXT,
  record_id BIGINT REFERENCES records(id) ON DELETE SET NULL,
  counterparty_id BIGINT REFERENCES records(id) ON DELETE SET NULL,
  number TEXT NOT NULL DEFAULT '',
  issued_at DATE,
  due_at DATE,
  currency TEXT,
  amount NUMERIC(18,2),
  paid_amount NUMERIC(18,2),
  state TEXT NOT NULL DEFAULT 'unknown',
  source_updated_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload JSONB NOT NULL DEFAULT '{}',
  UNIQUE (account_id,provider,source_key,kind,external_id)
);
CREATE INDEX IF NOT EXISTS document_workflow_external_record_idx
  ON document_workflow_external_documents(account_id,record_id,kind);
CREATE INDEX IF NOT EXISTS document_workflow_external_contract_idx
  ON document_workflow_external_documents(account_id,provider,source_key,external_contract_id);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS attachment_id BIGINT REFERENCES record_attachments(id) ON DELETE RESTRICT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS snapshot JSONB;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS sha256 TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS workflow_revision INTEGER;
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['document_workflow_cases','document_workflow_external_documents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I',t);
    EXECUTE format('CREATE POLICY account_isolation ON %I USING (account_id = NULLIF(current_setting(''app.current_account'',true),'''')::bigint) WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'',true),'''')::bigint)',t);
  END LOOP;
END $$;

-- section: 0125_onec_sync_state
CREATE TABLE IF NOT EXISTS onec_sync_state (
  account_id BIGINT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  last_attempt_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_error TEXT,
  last_error_at TIMESTAMPTZ
);
ALTER TABLE onec_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE onec_sync_state FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON onec_sync_state;
CREATE POLICY account_isolation ON onec_sync_state
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON onec_sync_state TO avateam_app;

-- section: 0126_channel_bots
CREATE TABLE IF NOT EXISTS channel_bots (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel       text   NOT NULL CHECK (channel IN ('telegram', 'max')),
  external_id   text   NOT NULL,
  username      text   NOT NULL DEFAULT '',
  title         text   NOT NULL,
  token_enc     text   NOT NULL,
  secret_hash   text   NOT NULL DEFAULT '',
  team_id       bigint REFERENCES teams(id) ON DELETE SET NULL,
  project_id    bigint REFERENCES records(id) ON DELETE SET NULL,
  assignee_ids  bigint[] NOT NULL DEFAULT '{}',
  greeting      text   NOT NULL DEFAULT '',
  is_active     boolean NOT NULL DEFAULT TRUE,
  connected_at  timestamptz,
  last_error    text   NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, channel, external_id)
);

CREATE TABLE IF NOT EXISTS channel_identities (
  account_id        bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel           text   NOT NULL,
  external_user_id  text   NOT NULL,
  contact_id        bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, channel, external_user_id)
);
CREATE INDEX IF NOT EXISTS idx_channel_identities_contact ON channel_identities (contact_id);

CREATE TABLE IF NOT EXISTS channel_inbound_seen (
  account_id   bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  bot_id       bigint NOT NULL REFERENCES channel_bots(id) ON DELETE CASCADE,
  event_key    text   NOT NULL,
  seen_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_channel_inbound_seen_at ON channel_inbound_seen (seen_at);

ALTER TABLE channel_bots ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_bots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON channel_bots;
CREATE POLICY account_isolation ON channel_bots
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

ALTER TABLE channel_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_identities FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON channel_identities;
CREATE POLICY account_isolation ON channel_identities
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

ALTER TABLE channel_inbound_seen ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_inbound_seen FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON channel_inbound_seen;
CREATE POLICY account_isolation ON channel_inbound_seen
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

GRANT SELECT, INSERT, UPDATE, DELETE ON channel_bots, channel_identities, channel_inbound_seen TO avateam_app;

-- section: 0127_channel_bots_whatsapp
ALTER TABLE channel_bots DROP CONSTRAINT IF EXISTS channel_bots_channel_check;
ALTER TABLE channel_bots ADD CONSTRAINT channel_bots_channel_check
  CHECK (channel IN ('telegram', 'max', 'whatsapp'));

-- section: 0128_ticket_queue
ALTER TABLE records ADD COLUMN IF NOT EXISTS taken_at TIMESTAMPTZ;
ALTER TABLE records ADD COLUMN IF NOT EXISTS taken_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_record_unread
  ON notifications (record_id)
  WHERE read_at IS NULL;

-- section: 0129_contract_templates
ALTER TABLE document_templates DROP CONSTRAINT IF EXISTS document_templates_format_check;
ALTER TABLE document_templates ADD CONSTRAINT document_templates_format_check
  CHECK (format IN ('text', 'markdown', 'html', 'docx'));
ALTER TABLE document_templates ADD COLUMN IF NOT EXISTS contract_kind TEXT;
ALTER TABLE document_templates ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS document_template_versions (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  template_id BIGINT NOT NULL REFERENCES document_templates(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL CHECK (version > 0),
  storage_key TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  size_bytes  BIGINT NOT NULL,
  filename    TEXT NOT NULL,
  fields      JSONB NOT NULL DEFAULT '[]'::jsonb,
  source      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (template_id, version)
);
CREATE INDEX IF NOT EXISTS document_template_versions_storage_idx ON document_template_versions (storage_key);

ALTER TABLE document_templates ADD COLUMN IF NOT EXISTS current_version_id BIGINT
  REFERENCES document_template_versions(id) ON DELETE SET NULL;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS template_version_id BIGINT
  REFERENCES document_template_versions(id) ON DELETE RESTRICT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS root_id BIGINT REFERENCES documents(id) ON DELETE CASCADE;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS edition INTEGER CHECK (edition IS NULL OR edition > 0);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS supersedes_id BIGINT REFERENCES documents(id) ON DELETE NO ACTION;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS number TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS doc_date DATE;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS fields_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS documents_supersedes_uq ON documents (supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS documents_root_idx ON documents (root_id, edition);

CREATE TABLE IF NOT EXISTS document_comparisons (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id           BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  attachment_id       BIGINT NOT NULL REFERENCES record_attachments(id) ON DELETE CASCADE,
  document_id         BIGINT REFERENCES documents(id) ON DELETE SET NULL,
  template_version_id BIGINT REFERENCES document_template_versions(id) ON DELETE SET NULL,
  verdict             TEXT NOT NULL CHECK (verdict IN ('match', 'differs', 'unrelated', 'impossible')),
  coverage            NUMERIC(5,4) NOT NULL DEFAULT 0,
  summary             TEXT NOT NULL DEFAULT '',
  flags               JSONB NOT NULL DEFAULT '{}'::jsonb,
  counts              JSONB NOT NULL DEFAULT '{}'::jsonb,
  findings            JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes               JSONB NOT NULL DEFAULT '[]'::jsonb,
  engine_version      TEXT NOT NULL,
  created_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS document_comparisons_record_idx ON document_comparisons (record_id, id DESC);

CREATE TABLE IF NOT EXISTS document_number_counters (
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  series     TEXT NOT NULL,
  year       INTEGER NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  PRIMARY KEY (account_id, series, year)
);

DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['document_template_versions', 'document_comparisons', 'document_number_counters'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format('CREATE POLICY account_isolation ON %I USING (account_id = NULLIF(current_setting(''app.current_account'',true),'''')::bigint) WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'',true),'''')::bigint)', t);
  END LOOP;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON document_template_versions, document_comparisons, document_number_counters TO avateam_app;
  END IF;
END $$;

INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, 'signer', 'Подписант (в лице кого)', 'text', '{}'::jsonb, 'Реквизиты',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + 1
  FROM object_types ot
 WHERE ot.key = 'counterparty'
   AND NOT EXISTS (SELECT 1 FROM fields f WHERE f.object_type_id = ot.id AND f.key = 'signer');

-- section: 0130_support_mailbox
ALTER TABLE email_imap_accounts ADD COLUMN IF NOT EXISTS support_line BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE email_imap_accounts ADD COLUMN IF NOT EXISTS support_team_id BIGINT REFERENCES teams(id) ON DELETE SET NULL;

-- section: 0131_ticket_client
CREATE OR REPLACE FUNCTION phone_key(raw text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
           WHEN k.d ~ '^8[0-9]{10}$' THEN '7' || substr(k.d, 2)
           WHEN k.d ~ '^9[0-9]{9}$' THEN '7' || k.d
           ELSE k.d
         END
    FROM (SELECT regexp_replace(COALESCE(raw, ''), '[^0-9]', '', 'g') AS d) k
   WHERE length(k.d) >= 10
$$;

CREATE OR REPLACE FUNCTION phone_keys(raw text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(array_agg(DISTINCT k) FILTER (WHERE k IS NOT NULL), '{}')
    FROM (SELECT phone_key(p) AS k FROM regexp_split_to_table(COALESCE(raw, ''), E'[,;/\\n]') AS p) s
$$;

ALTER TABLE records ADD COLUMN IF NOT EXISTS contact_id BIGINT REFERENCES records(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_records_contact ON records (contact_id) WHERE contact_id IS NOT NULL;

UPDATE records t
   SET contact_id = p.id,
       counterparty_id = (SELECT org.id FROM records org
                            JOIN object_types oot ON oot.id = org.object_type_id AND oot.key = 'counterparty'
                           WHERE org.id = p.counterparty_id)
  FROM records p
  JOIN object_types pt ON pt.id = p.object_type_id AND pt.key = 'contact'
  JOIN object_types tt ON tt.key = 'ticket'
 WHERE t.counterparty_id = p.id
   AND t.object_type_id = tt.id
   AND t.contact_id IS NULL;

-- section: 0132_onec_manual_links
ALTER TABLE document_workflow_external_documents
  ADD COLUMN IF NOT EXISTS manual_record_id BIGINT REFERENCES records(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS manual_linked_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS manual_linked_at TIMESTAMPTZ;

DO $$ BEGIN
  ALTER TABLE document_workflow_external_documents ADD CONSTRAINT document_workflow_external_manual_contract
    CHECK (manual_linked_at IS NULL OR kind = 'contract');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- section: 0133_channel_files
CREATE TABLE IF NOT EXISTS channel_file_queue (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id     bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  action_id     bigint NOT NULL REFERENCES record_actions(id) ON DELETE CASCADE,
  bot_id        bigint REFERENCES channel_bots(id) ON DELETE SET NULL,
  channel       text   NOT NULL,
  file_index    int    NOT NULL,
  file          jsonb  NOT NULL,
  status        text   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'failed')),
  attempts      int    NOT NULL DEFAULT 0,
  next_try_at   timestamptz NOT NULL DEFAULT now(),
  last_error    text,
  attachment_id bigint REFERENCES record_attachments(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (action_id, file_index)
);
CREATE INDEX IF NOT EXISTS idx_channel_file_queue_due ON channel_file_queue (next_try_at) WHERE status = 'pending';

ALTER TABLE channel_file_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_file_queue FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON channel_file_queue;
CREATE POLICY account_isolation ON channel_file_queue
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON channel_file_queue TO avateam_app;
  END IF;
END $$;

-- section: 0134_record_actions_direction_idx
CREATE INDEX IF NOT EXISTS idx_record_actions_direction
  ON record_actions (record_id, created_at)
  WHERE direction IS NOT NULL;

-- section: 0135_deal_source_mail
UPDATE fields f
   SET options = jsonb_set(f.options, '{values}', (f.options->'values') || '["Письмо"]'::jsonb)
  FROM object_types ot
 WHERE ot.id = f.object_type_id AND ot.key = 'deal'
   AND f.key = 'source' AND f.type = 'list'
   AND jsonb_typeof(f.options->'values') = 'array'
   AND NOT (f.options->'values') ? 'Письмо';

-- section: 0136_onec_party_balances
CREATE TABLE IF NOT EXISTS onec_party_balances (
  account_id bigint      NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source_key text        NOT NULL,
  inn        text        NOT NULL,
  debt       numeric     NOT NULL DEFAULT 0,
  advance    numeric     NOT NULL DEFAULT 0,
  synced_at  timestamptz NOT NULL,
  PRIMARY KEY (account_id, source_key, inn)
);

ALTER TABLE onec_party_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE onec_party_balances FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON onec_party_balances;
CREATE POLICY account_isolation ON onec_party_balances
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON onec_party_balances TO avateam_app;
  END IF;
END $$;

-- section: 0137_wiki_sibling_order
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY account_id, parent_id
           ORDER BY (kind = 'folder') DESC, position, id
         ) - 1 AS pos
    FROM dev_wiki_pages
)
UPDATE dev_wiki_pages p
   SET position = r.pos
  FROM ranked r
 WHERE p.id = r.id AND p.position <> r.pos;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_parent_position
  ON dev_wiki_pages (account_id, parent_id, position, id);

-- section: 0138_board_move_on_status_default_off
ALTER TABLE boards ALTER COLUMN move_on_status SET DEFAULT false;

COMMENT ON COLUMN boards.move_on_status IS
  'Двигать карточку при смене статуса записи в колонку с этим статусом (жучок №55); у новых досок выключено (жучок №75)';

-- section: 0141_channel_files_failed_mark
WITH failed AS (
  SELECT action_id, array_agg(file_index) AS idx
    FROM channel_file_queue
   WHERE status = 'failed'
   GROUP BY action_id
)
UPDATE record_actions a
   SET payload = jsonb_set(a.payload, '{files}', (
         SELECT jsonb_agg(
                  CASE WHEN (e.ord - 1)::int = ANY (f.idx) AND jsonb_typeof(e.val) = 'object'
                            AND e.val->'attachmentId' IS NULL
                       THEN e.val || '{"failed": true}'::jsonb
                       ELSE e.val END
                  ORDER BY e.ord)
           FROM jsonb_array_elements(a.payload->'files') WITH ORDINALITY AS e(val, ord)))
  FROM failed f
 WHERE a.id = f.action_id
   AND jsonb_typeof(a.payload->'files') = 'array'
   AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(a.payload->'files') WITH ORDINALITY AS e(val, ord)
          WHERE (e.ord - 1)::int = ANY (f.idx) AND jsonb_typeof(e.val) = 'object'
            AND e.val->'attachmentId' IS NULL AND e.val->'failed' IS NULL);

-- section: 0142_mail_audit_fixes
DO $$
DECLARE renamed int;
BEGIN
  WITH dups AS (
    SELECT id, row_number() OVER (PARTITION BY mailbox_id, message_id ORDER BY id) AS n
      FROM email_messages
     WHERE message_id IS NOT NULL
  )
  UPDATE email_messages m
     SET message_id = left(m.message_id, 480) || '#dup' || m.id
    FROM dups
   WHERE dups.id = m.id AND dups.n > 1;
  GET DIAGNOSTICS renamed = ROW_COUNT;
  IF renamed > 0 THEN
    RAISE NOTICE '0142: повторов письма в ящике переименовано: %', renamed;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_email_messages_mailbox_message
  ON email_messages (mailbox_id, message_id);

CREATE TABLE IF NOT EXISTS email_personal_auto_replies (
  mailbox_id BIGINT      NOT NULL REFERENCES email_mailboxes(id) ON DELETE CASCADE,
  sender     TEXT        NOT NULL,
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mailbox_id, sender)
);

ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS auto_submitted BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION mail_extra_emails(data jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(array_agg(lower(btrim(x))) FILTER (WHERE btrim(x) <> ''), '{}'::text[])
    FROM unnest(regexp_split_to_array(coalesce(data->>'emails', ''), E'[,;\n]+')) AS x
$$;

CREATE INDEX IF NOT EXISTS records_mail_extra_emails_idx
  ON records USING gin (mail_extra_emails(data))
  WHERE deleted_at IS NULL AND data ? 'emails';

-- section: 0143_api_key_expiry
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expiry_notified_at TIMESTAMPTZ;

UPDATE api_keys SET expires_at = now() + interval '90 days' WHERE expires_at IS NULL;

ALTER TABLE api_keys ALTER COLUMN expires_at SET DEFAULT now() + interval '90 days';
ALTER TABLE api_keys ALTER COLUMN expires_at SET NOT NULL;

COMMENT ON COLUMN api_keys.expires_at IS
  'До какого момента ключ действует. Просроченный ключ не проходит аутентификацию MCP (401).';
COMMENT ON COLUMN api_keys.expiry_notified_at IS
  'Когда разослано предупреждение о скором конце срока (за 7 дней). Снимается при продлении.';

-- section: 0144_contract_payment_days
INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, 'payment_days', 'Срок оплаты счёта, рабочих дней', 'number',
       '{"decimals": 0, "integer": true, "min": 0, "max": 365, "placeholder": "5 — по умолчанию"}'::jsonb, 'Общий',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + 1
  FROM object_types ot
 WHERE ot.key = 'contract'
ON CONFLICT (object_type_id, key) DO NOTHING;

-- section: 0145_mail_sent_folder_sync
ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS sent_folder       TEXT,
  ADD COLUMN IF NOT EXISTS sent_last_uid     BIGINT      NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sent_uid_validity BIGINT,
  ADD COLUMN IF NOT EXISTS sent_synced_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sent_error        TEXT,
  ADD COLUMN IF NOT EXISTS append_sent       BOOLEAN     NOT NULL DEFAULT FALSE;

-- section: 0150_mail_contact_addresses
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION mail_contact_emails(data jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(array_agg(DISTINCT e), '{}'::text[])
    FROM unnest(ARRAY[lower(btrim(data->>'email'))] || mail_extra_emails(data)) AS e
   WHERE e IS NOT NULL AND e <> ''
$$;

CREATE TABLE IF NOT EXISTS mail_contact_addresses (
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id  BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  email      TEXT   NOT NULL,
  PRIMARY KEY (record_id, email)
);
CREATE INDEX IF NOT EXISTS mail_contact_addresses_lookup
  ON mail_contact_addresses (account_id, email);

ALTER TABLE mail_contact_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_contact_addresses FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON mail_contact_addresses;
CREATE POLICY account_isolation ON mail_contact_addresses
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON mail_contact_addresses TO avateam_app;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION mail_contact_addresses_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.object_type_id = OLD.object_type_id
     AND NEW.account_id = OLD.account_id
     AND (NEW.data->'email') IS NOT DISTINCT FROM (OLD.data->'email')
     AND (NEW.data->'emails') IS NOT DISTINCT FROM (OLD.data->'emails') THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM mail_contact_addresses WHERE record_id = NEW.id;
  END IF;
  IF (NEW.data ? 'email' OR NEW.data ? 'emails') AND EXISTS (
    SELECT 1 FROM object_types ot
     WHERE ot.id = NEW.object_type_id AND ot.account_id = NEW.account_id
       AND ot.key IN ('contact', 'counterparty')
  ) THEN
    INSERT INTO mail_contact_addresses (account_id, record_id, email)
    SELECT NEW.account_id, NEW.id, e FROM unnest(mail_contact_emails(NEW.data)) AS e
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS mail_contact_addresses_sync ON records;
CREATE TRIGGER mail_contact_addresses_sync
  AFTER INSERT OR UPDATE OF data, object_type_id, account_id ON records
  FOR EACH ROW EXECUTE FUNCTION mail_contact_addresses_sync();

INSERT INTO mail_contact_addresses (account_id, record_id, email)
SELECT r.account_id, r.id, e
  FROM records r
  JOIN object_types ot ON ot.id = r.object_type_id AND ot.account_id = r.account_id
                      AND ot.key IN ('contact', 'counterparty')
  CROSS JOIN LATERAL unnest(mail_contact_emails(r.data)) AS e
 WHERE r.data ? 'email' OR r.data ? 'emails'
ON CONFLICT DO NOTHING;

ANALYZE mail_contact_addresses;

-- section: 0155_record_attachments_uploaded_by
ALTER TABLE record_attachments
  ADD COLUMN IF NOT EXISTS uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

-- section: 0165_deal_amount_bounds
UPDATE fields f
   SET options = COALESCE(f.options, '{}'::jsonb) || '{"min": 0}'::jsonb
  FROM object_types ot
 WHERE ot.id = f.object_type_id
   AND ot.key IN ('deal', 'contract')
   AND f.key = 'amount'
   AND f.type = 'money'
   AND NOT (COALESCE(f.options, '{}'::jsonb) ? 'min');

UPDATE fields f
   SET options = COALESCE(f.options, '{}'::jsonb) || '{"min": 0, "max": 100}'::jsonb
  FROM object_types ot
 WHERE ot.id = f.object_type_id
   AND ot.key = 'deal'
   AND f.type = 'number'
   AND (f.key = 'probability' OR f.name ILIKE 'вероятность%')
   AND NOT (COALESCE(f.options, '{}'::jsonb) ? 'min')
   AND NOT (COALESCE(f.options, '{}'::jsonb) ? 'max');

-- section: 0175_records_delete_request
SET LOCAL lock_timeout = '10s';

ALTER TABLE records
  ADD COLUMN IF NOT EXISTS delete_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delete_requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

COMMENT ON COLUMN records.delete_requested_at IS
  'Когда запись поставили «На удаление» (без права удаления типа). NULL — не помечена. '
  'Удаляет её тот, у кого право удаления есть; при восстановлении из Корзины пометка снимается.';
COMMENT ON COLUMN records.delete_requested_by IS 'Кто поставил запись «На удаление».';

CREATE INDEX IF NOT EXISTS idx_records_delete_requested
  ON records (account_id, object_type_id) WHERE delete_requested_at IS NOT NULL AND deleted_at IS NULL;

-- section: 0176_contact_position
INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, 'position', 'Должность', 'string', '{}'::jsonb, 'Общий',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + 1
  FROM object_types ot
 WHERE ot.key = 'contact'
   AND NOT EXISTS (
     SELECT 1 FROM fields f WHERE f.object_type_id = ot.id AND lower(btrim(f.name)) = 'должность'
   )
ON CONFLICT (object_type_id, key) DO NOTHING;

-- section: 0180_legacy_tickets_link_clients
DO $$
DECLARE
  linked_code int;
  linked_name int;
BEGIN
  CREATE TEMP TABLE legacy_link_target ON COMMIT DROP AS
  WITH cp AS (
    SELECT r.account_id, r.id,
           translate((regexp_match(coalesce(r.title, '') || ' ' || coalesce(r.data->>'legal_name', ''), '([AА]0\d{3})'))[1], 'А', 'A') AS code
      FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
     WHERE r.deleted_at IS NULL),
  via_contact AS (
    SELECT p.account_id, p.counterparty_id AS id,
           translate((regexp_match(p.data->>'organization', '([AА]0\d{3})'))[1], 'А', 'A') AS code
      FROM records p JOIN object_types ot ON ot.id = p.object_type_id AND ot.key = 'contact'
      JOIN records org ON org.id = p.counterparty_id AND org.deleted_at IS NULL
     WHERE p.deleted_at IS NULL),
  by_code AS (
    SELECT account_id, code, array_agg(DISTINCT id) AS ids FROM (
      SELECT account_id, code, id FROM cp WHERE code IS NOT NULL
      UNION SELECT account_id, code, id FROM via_contact WHERE code IS NOT NULL) m
    GROUP BY account_id, code),
  tickets AS (
    SELECT t.id, t.account_id, t.status_id,
           translate((regexp_match(t.title, '(?:^|[^A-Za-zА-Яа-я0-9])([AА]0\d{3})(?:[^0-9]|$)'))[1], 'А', 'A') AS code,
           btrim(regexp_replace(translate(lower(
             CASE WHEN length(tl.tail) - length(replace(tl.tail, ')', '')) > length(tl.tail) - length(replace(tl.tail, '(', ''))
                  THEN regexp_replace(tl.tail, '\)\s*$', '') ELSE tl.tail END
           ), 'ё«»"“”„''', 'е'), '\s+', ' ', 'g'), ' ,.;:-') AS org_name
      FROM records t JOIN object_types tt ON tt.id = t.object_type_id AND tt.key = 'ticket'
      CROSS JOIN LATERAL (SELECT substring(t.title from '(?:^|[^A-Za-zА-Яа-я0-9])[AА]0\d{3}[\s,]+(.+)$') AS tail) tl
     WHERE t.deleted_at IS NULL AND t.counterparty_id IS NULL AND t.data ? '_planfixId'),
  cp_names AS (
    SELECT r.account_id, r.id,
           btrim(regexp_replace(translate(lower(r.title), 'ё«»"“”„''', 'е'), '\s+', ' ', 'g'), ' ,.;:-') AS name
      FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
     WHERE r.deleted_at IS NULL),
  by_name AS (
    SELECT tk.account_id, tk.code, array_agg(DISTINCT n.id) AS ids
      FROM tickets tk JOIN cp_names n ON n.account_id = tk.account_id AND n.name = tk.org_name
     WHERE tk.code IS NOT NULL AND length(tk.org_name) >= 6
     GROUP BY tk.account_id, tk.code),
  mapping AS (
    SELECT account_id, code, ids, 'code'::text AS via FROM by_code
    UNION ALL
    SELECT bn.account_id, bn.code, bn.ids, 'name'::text FROM by_name bn
     WHERE NOT EXISTS (SELECT 1 FROM by_code bc WHERE bc.account_id = bn.account_id AND bc.code = bn.code))
  SELECT tk.id, tk.code, m.ids[1] AS cp, m.via,
         COALESCE((SELECT s.active FROM statuses s WHERE s.id = tk.status_id), true) AS is_open,
         EXISTS (
           SELECT 1 FROM records k
             JOIN object_types kt ON kt.id = k.object_type_id AND kt.key = 'contract'
             LEFT JOIN statuses ks ON ks.id = k.status_id
            WHERE k.account_id = tk.account_id AND k.deleted_at IS NULL AND (k.status_id IS NULL OR ks.active)
              AND (k.counterparty_id = m.ids[1] OR k.data->>'companyId' = m.ids[1]::text)) AS has_contract
    FROM tickets tk JOIN mapping m ON m.account_id = tk.account_id AND m.code = tk.code
   WHERE cardinality(m.ids) = 1;

  UPDATE records t
     SET counterparty_id = g.cp,
         data = t.data
           || jsonb_build_object('_linkedByCode', g.code, '_linkedByMigration', '0180')
           || CASE WHEN g.via = 'name' THEN jsonb_build_object('_linkedVia', 'name') ELSE '{}'::jsonb END
           || CASE WHEN NOT g.is_open THEN '{}'::jsonb ELSE
                CASE WHEN t.data ? 'slaLevel' THEN jsonb_build_object('_prev_slaLevel', t.data->'slaLevel') ELSE '{}'::jsonb END
                || CASE WHEN t.data ? 'needsCompany' THEN jsonb_build_object('_prev_needsCompany', t.data->'needsCompany') ELSE '{}'::jsonb END
                || jsonb_build_object('slaLevel', CASE WHEN g.has_contract THEN 'Приоритетный' ELSE 'Стандартный' END,
                                      'needsCompany', false)
              END
    FROM legacy_link_target g
   WHERE t.id = g.id AND t.counterparty_id IS NULL;

  SELECT count(*) FILTER (WHERE via = 'code'), count(*) FILTER (WHERE via = 'name')
    INTO linked_code, linked_name FROM legacy_link_target;
  RAISE NOTICE 'Обращения из Planfix: привязано к клиенту по коду в карточке — %, по названию из заголовка — %',
    linked_code, linked_name;
END $$;

-- section: 0182_ticket_sla_escalation
SET LOCAL lock_timeout = '10s';

ALTER TABLE records
  ADD COLUMN IF NOT EXISTS sla_escalate_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sla_escalated_at TIMESTAMPTZ;

COMMENT ON COLUMN records.sla_escalate_at IS
  'Когда сообщить руководителям, если обращение так никто и не взял. Ставит SLA-свип при просрочке '
  'обращения без исполнителя; NULL — эскалация не назначена или уже прошла.';
COMMENT ON COLUMN records.sla_escalated_at IS
  'Когда руководителям сообщили, что обращение никто не взял. Сбрасывается новой просрочкой.';

CREATE INDEX IF NOT EXISTS idx_records_sla_escalate
  ON records (sla_escalate_at)
  WHERE sla_escalate_at IS NOT NULL;

UPDATE records r
   SET sla_escalate_at = now()
  FROM object_types ot, statuses s
 WHERE ot.id = r.object_type_id AND ot.key = 'ticket'
   AND s.id = r.status_id AND s.active
   AND r.deleted_at IS NULL
   AND NOT (r.data ? '_planfixId')
   AND r.sla_notified_at IS NOT NULL
   AND r.sla_deadline_at IS NOT NULL AND r.sla_deadline_at <= now()
   AND r.sla_escalate_at IS NULL AND r.sla_escalated_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM record_assignees x WHERE x.record_id = r.id AND x.role = 'assignee');

-- section: 0186_task_priority_duplicates_hidden
UPDATE fields f
   SET options = COALESCE(f.options, '{}'::jsonb)
                 || jsonb_build_object('hidden', true, '_hiddenBy', '0186_task_priority_duplicates')
  FROM object_types ot
 WHERE ot.id = f.object_type_id
   AND ot.key = 'task'
   AND btrim(f.name) LIKE ANY (ARRAY['Приоритет%', 'приоритет%', 'ПРИОРИТЕТ%', 'Важност%', 'важност%', 'ВАЖНОСТ%'])
   AND COALESCE(f.options->>'hidden', '') <> 'true';

-- section: 0187_status_archived
SET LOCAL lock_timeout = '10s';

ALTER TABLE statuses ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN statuses.archived IS
  'Архивный статус: записи его сохраняют, но для выбора он не предлагается '
  '(фильтр и канбан показывают его, только пока он есть у записей). Жучок №116.';

UPDATE statuses s
   SET archived = TRUE
  FROM object_types ot
 WHERE ot.status_set_id = s.status_set_id
   AND ot.key = 'task'
   AND s.key IN ('self_employed', 'article')
   AND s.archived = FALSE;

-- section: 0188_task_taker_backfill
CREATE TABLE IF NOT EXISTS task_taker_backfill_0188 (
  record_id        BIGINT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  user_id          BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_action_id BIGINT NOT NULL,
  taken_at         TIMESTAMPTZ NOT NULL,
  log_action_id    BIGINT,
  applied_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE task_taker_backfill_0188 IS
  'Жучок №130: кому и по какому переходу в «В работе» назначен исполнитель задним числом (0188). Для отката.';

WITH last_change AS (
  SELECT DISTINCT ON (a.record_id)
         a.record_id, a.id AS action_id, a.author_id, a.created_at, a.payload
    FROM record_actions a
    JOIN records r ON r.id = a.record_id
    JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
    JOIN statuses st ON st.id = r.status_id AND st.key = 'in_progress'
   WHERE a.type = 'status_change'
     AND r.deleted_at IS NULL
     AND COALESCE(r.data->>'_dev', '') <> 'true'
     AND NOT EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee')
   ORDER BY a.record_id, a.id DESC
),
takers AS (
  SELECT lc.record_id, lc.action_id, lc.author_id AS user_id, lc.created_at,
         NULLIF(btrim(COALESCE(u.name, '') || ' ' || COALESCE(u.surname, '')), '') AS name,
         CASE WHEN EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = acc.timezone)
              THEN acc.timezone ELSE 'UTC' END AS tz
    FROM last_change lc
    JOIN records r ON r.id = lc.record_id
    JOIN accounts acc ON acc.id = r.account_id
    JOIN users u ON u.id = lc.author_id
   WHERE lc.author_id IS NOT NULL
     AND (lc.payload->>'toKey' = 'in_progress' OR lc.payload->>'to' = r.status_id::text)
     AND u.kind <> 'client'
     AND COALESCE(u.status, 'active') = 'active'
),
assigned AS (
  INSERT INTO record_assignees (record_id, user_id, role)
  SELECT record_id, user_id, 'assignee' FROM takers
  ON CONFLICT DO NOTHING
  RETURNING record_id, user_id
),
logged AS (
  INSERT INTO record_actions (record_id, author_id, type, text, payload)
  SELECT t.record_id, NULL, 'system',
         'назначен исполнитель: ' || COALESCE(t.name, 'Пользователь ' || t.user_id)
           || ' — взял задачу в работу ' || to_char(t.created_at AT TIME ZONE t.tz, 'DD.MM.YYYY')
           || ' (назначено по ленте)',
         jsonb_build_object('kind', 'assignee', 'action', 'added', 'userId', t.user_id, 'role', 'assignee',
                            'reason', 'took_in_progress', 'backfill', '0188', 'sourceActionId', t.action_id)
    FROM takers t
    JOIN assigned a ON a.record_id = t.record_id AND a.user_id = t.user_id
  RETURNING id, record_id
)
INSERT INTO task_taker_backfill_0188 (record_id, user_id, source_action_id, taken_at, log_action_id)
SELECT t.record_id, t.user_id, t.action_id, t.created_at, l.id
  FROM takers t
  JOIN logged l ON l.record_id = t.record_id
ON CONFLICT (record_id) DO NOTHING;

-- section: 0189_closed_cards_to_status_column
CREATE TABLE IF NOT EXISTS board_closed_cards_0189 (
  location_id    BIGINT PRIMARY KEY REFERENCES record_locations(id) ON DELETE CASCADE,
  record_id      BIGINT NOT NULL,
  board_id       BIGINT NOT NULL,
  from_column_id BIGINT NOT NULL,
  to_column_id   BIGINT NOT NULL,
  moved_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE board_closed_cards_0189 IS
  'Жучок №134: закрытые задачи, перенесённые 0189 в колонку своего статуса (из какой колонки — для отката).';

WITH candidates AS (
  SELECT l.id AS location_id, l.record_id, l.board_id, l.column_id AS from_column_id, col.id AS to_column_id
    FROM record_locations l
    JOIN boards b ON b.id = l.board_id
     AND b.move_on_status AND b.closed_at IS NULL AND b.archived_at IS NULL
    JOIN board_columns cur ON cur.id = l.column_id
    JOIN records r ON r.id = l.record_id AND r.deleted_at IS NULL
    JOIN statuses st ON st.id = r.status_id AND st.active = FALSE
    JOIN LATERAL (
      SELECT c2.id FROM board_columns c2
       WHERE c2.board_id = l.board_id AND c2.status_key = st.key
       ORDER BY c2.position, c2.id
       LIMIT 1
    ) col ON TRUE
   WHERE cur.stage NOT IN ('done', 'cancelled')
     AND cur.status_key IS DISTINCT FROM st.key
     AND col.id <> l.column_id
),
saved AS (
  INSERT INTO board_closed_cards_0189 (location_id, record_id, board_id, from_column_id, to_column_id)
  SELECT location_id, record_id, board_id, from_column_id, to_column_id FROM candidates
  ON CONFLICT (location_id) DO NOTHING
  RETURNING location_id, to_column_id
)
UPDATE record_locations l
   SET column_id = s.to_column_id
  FROM saved s
 WHERE l.id = s.location_id;

-- section: 0191_contract_law_dates
WITH target AS (
  SELECT r.id, r.data, r.start_at, r.due_at, a.timezone AS tz,
         COALESCE(r.data->>'end', '') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-06' AS end_from_law
    FROM records r
    JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'contract'
    JOIN accounts a ON a.id = r.account_id
   WHERE r.data->>'start' = '2011-04-06'
     AND NOT (r.data ? '_prev_start')
     AND (
       concat_ws(' ', r.data->>'subject', r.data->>'items')
         ~ '(^|[^0-9])63[^0-9]{0,3}[фФ][зЗ]|6[[:space:]]+[аА]преля[[:space:]]+2011'
       OR EXISTS (
         SELECT 1 FROM record_attachments att
          WHERE att.record_id = r.id
            AND COALESCE(att.extracted->'evidence'->>'startAt', '')
              ~ '(^|[^0-9])63[^0-9]{0,3}[фФ][зЗ]|6[[:space:]]+[аА]преля[[:space:]]+2011'
       )
     )
),
fixed AS (
  SELECT t.id, t.data, t.due_at, t.end_from_law,
         CASE WHEN t.start_at IS NOT NULL THEN to_char(t.start_at AT TIME ZONE t.tz, 'YYYY-MM-DD') END AS new_start,
         CASE WHEN t.end_from_law AND t.due_at IS NOT NULL
              THEN (t.due_at AT TIME ZONE 'UTC')::date = left(t.data->>'end', 10)::date
                   OR (t.due_at AT TIME ZONE t.tz)::date = left(t.data->>'end', 10)::date
              ELSE false END AS due_from_law,
         t.tz
    FROM target t
),
planned AS (
  SELECT f.*,
         CASE WHEN f.end_from_law AND f.due_at IS NOT NULL AND NOT f.due_from_law
              THEN to_char(f.due_at AT TIME ZONE f.tz, 'YYYY-MM-DD') END AS new_end
    FROM fixed f
),
updated AS (
  UPDATE records r
     SET data = (r.data - 'start' - 'end')
                || jsonb_build_object('_prev_start', r.data->'start')
                || CASE WHEN p.end_from_law THEN jsonb_build_object('_prev_end', r.data->'end') ELSE '{}'::jsonb END
                || CASE WHEN p.new_start IS NOT NULL THEN jsonb_build_object('start', p.new_start) ELSE '{}'::jsonb END
                || CASE WHEN NOT p.end_from_law AND r.data ? 'end' THEN jsonb_build_object('end', r.data->'end')
                        WHEN p.new_end IS NOT NULL THEN jsonb_build_object('end', p.new_end)
                        ELSE '{}'::jsonb END
                || CASE WHEN p.due_from_law THEN jsonb_build_object('_prev_due_at', to_jsonb(r.due_at)) ELSE '{}'::jsonb END,
         due_at = CASE WHEN p.due_from_law THEN NULL ELSE r.due_at END
    FROM planned p
   WHERE r.id = p.id
  RETURNING r.id
)
INSERT INTO record_actions (record_id, author_id, type, payload)
SELECT p.id, NULL::bigint, 'field_change',
       jsonb_build_object(
         'migration', '0191',
         'changes',
         jsonb_build_array(jsonb_build_object(
           'key', 'start', 'label', 'Начало', 'old', p.data->'start', 'new', p.new_start,
           'note', 'была дата закона 63-ФЗ из разбора текста договора'))
         || CASE WHEN p.end_from_law THEN jsonb_build_array(jsonb_build_object(
              'key', 'end', 'label', 'Окончание', 'old', p.data->'end', 'new', p.new_end,
              'note', 'выведено разбором из даты закона')) ELSE '[]'::jsonb END
         || CASE WHEN p.due_from_law THEN jsonb_build_array(jsonb_build_object(
              'key', 'dueAt', 'label', 'Срок', 'old', to_jsonb(p.due_at), 'new', NULL,
              'note', 'поставлен тем же разбором')) ELSE '[]'::jsonb END)
  FROM planned p
  JOIN updated u ON u.id = p.id;

-- section: 0193_support_agent_kind
UPDATE users
   SET kind = 'agent'
 WHERE login = 'agent'
   AND lower(btrim(COALESCE(email, ''))) = 'agent@avateam.local'
   AND type = 'user'
   AND kind = 'staff';

-- section: 0194_field_permissions_edit_needs_view
UPDATE field_permissions
   SET can_edit = false
 WHERE NOT can_view
   AND can_edit;

ALTER TABLE field_permissions
  DROP CONSTRAINT IF EXISTS field_permissions_edit_needs_view;

ALTER TABLE field_permissions
  ADD CONSTRAINT field_permissions_edit_needs_view CHECK (can_view OR NOT can_edit);

-- section: 0196_sprint_due_account_timezone
CREATE TABLE IF NOT EXISTS sprint_due_tz_0196 (
  record_id  BIGINT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  board_id   BIGINT NOT NULL,
  time_zone  TEXT NOT NULL,
  old_due    TIMESTAMPTZ NOT NULL,
  new_due    TIMESTAMPTZ NOT NULL,
  moved_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE sprint_due_tz_0196 IS
  'Жучок №214: сроки из спринта, пересчитанные 0196 с UTC на пояс организации (прежний срок — для отката).';

WITH zones AS (
  SELECT a.id AS account_id, a.timezone AS tz
    FROM accounts a
   WHERE a.timezone IS NOT NULL
     AND a.timezone NOT IN ('UTC', 'Etc/UTC', 'Etc/GMT', 'GMT', 'Etc/Universal', 'Etc/Zulu')
     AND EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = a.timezone)
),
candidates AS (
  SELECT DISTINCT ON (r.id)
         r.id AS record_id, b.id AS board_id, b.name AS board_name, z.tz, r.due_at AS old_due,
         (b.ends_on + time '23:59') AT TIME ZONE z.tz AS new_due
    FROM records r
    JOIN zones z ON z.account_id = r.account_id
    JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
    LEFT JOIN statuses s ON s.id = r.status_id
    JOIN record_locations l ON l.record_id = r.id
    JOIN boards b ON b.id = l.board_id AND b.account_id = r.account_id AND b.ends_on IS NOT NULL
   WHERE r.deleted_at IS NULL
     AND s.active IS DISTINCT FROM FALSE
     AND r.due_at = (b.ends_on + time '23:59') AT TIME ZONE 'UTC'
   ORDER BY r.id, l.is_primary DESC, b.id
),
marked AS (
  SELECT c.*
    FROM candidates c
    JOIN LATERAL (
      SELECT ch
        FROM record_actions a
       CROSS JOIN LATERAL jsonb_array_elements(a.payload->'changes') ch
       WHERE a.record_id = c.record_id AND a.type = 'field_change' AND ch->>'key' = 'dueAt'
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT 1
    ) last ON last.ch->>'source' = 'sprint'
          AND (last.ch->>'boardId')::bigint = c.board_id
          AND (last.ch->>'new')::timestamptz = c.old_due
   WHERE c.new_due <> c.old_due
),
saved AS (
  INSERT INTO sprint_due_tz_0196 (record_id, board_id, time_zone, old_due, new_due)
  SELECT record_id, board_id, tz, old_due, new_due FROM marked
  ON CONFLICT (record_id) DO NOTHING
  RETURNING record_id, board_id, time_zone, old_due, new_due
),
moved AS (
  UPDATE records r
     SET due_at = s.new_due, updated_at = now()
    FROM saved s
   WHERE r.id = s.record_id
  RETURNING r.id
)
INSERT INTO record_actions (record_id, author_id, type, payload)
SELECT s.record_id, NULL, 'field_change',
       jsonb_build_object('changes', jsonb_build_array(jsonb_build_object(
         'key', 'dueAt',
         'label', 'Срок',
         'old', to_char(s.old_due AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'new', to_char(s.new_due AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'note', 'взят из спринта «' || b.name || '», пересчитан в поясе организации ' || s.time_zone,
         'source', 'sprint',
         'boardId', s.board_id)))
  FROM saved s
  JOIN moved m ON m.id = s.record_id
  JOIN boards b ON b.id = s.board_id;

-- section: 0199_mailbox_address_and_session_ip
WITH broken AS (
  SELECT m.id, m.account_id, m.user_id,
         lower(substring(m.email_address FROM '@([^@]*)$')) AS domain
    FROM email_mailboxes m
   WHERE m.email_address !~* '^[a-z0-9][a-z0-9._+-]*@[a-z0-9-]+(\.[a-z0-9-]+)+$'
), target AS (
  SELECT b.id,
         CASE WHEN b.domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' THEN b.domain ELSE 'avateam.ru' END AS domain,
         b.account_id, b.user_id
    FROM broken b
)
UPDATE email_mailboxes m
   SET email_address = CASE
         WHEN EXISTS (
           SELECT 1 FROM email_mailboxes o
            WHERE o.account_id = t.account_id AND o.id <> t.id
              AND o.email_address = 'user' || t.user_id || '@' || t.domain
         ) THEN 'user' || t.user_id || '-' || t.id || '@' || t.domain
         ELSE 'user' || t.user_id || '@' || t.domain
       END
  FROM target t
 WHERE m.id = t.id;

UPDATE users
   SET surname = ''
 WHERE btrim(COALESCE(surname, '')) <> ''
   AND (   lower(btrim(surname)) = lower(btrim(COALESCE(name, '')))
        OR (login LIKE '%@%' AND lower(btrim(surname)) = lower(btrim(login)))
        OR lower(btrim(surname)) = lower(btrim(COALESCE(email, ''))));

UPDATE email_mailboxes
   SET display_name = substring(display_name FROM '^(.+) \1$')
 WHERE display_name ~ '^(.+) \1$';

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip text;

COMMENT ON COLUMN sessions.ip IS
  'IP при входе (auth/sessions.createSession). Для сессий до 0199 — из auth_audit login_success, если нашлось.';

UPDATE sessions s
   SET ip = (
         SELECT a.ip
           FROM auth_audit a
          WHERE a.event = 'login_success'
            AND a.account_id = s.account_id
            AND a.details->>'userId' = s.user_id::text
            AND a.created_at BETWEEN s.created_at - interval '10 seconds'
                                 AND s.created_at + interval '10 seconds'
            AND COALESCE(a.ip, '') <> ''
          ORDER BY abs(extract(epoch FROM a.created_at - s.created_at))
          LIMIT 1
       )
 WHERE s.ip IS NULL
   AND s.expires_at > now();

-- section: 0200_records_recurred_from
ALTER TABLE records
  ADD COLUMN IF NOT EXISTS recurred_from_id bigint REFERENCES records(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS records_recurred_from_idx
  ON records (recurred_from_id)
  WHERE recurred_from_id IS NOT NULL;

UPDATE records r
   SET recurred_from_id = src.id
  FROM domain_events e
  JOIN records src ON src.id = CASE WHEN e.payload->>'recurredFrom' ~ '^[0-9]{1,18}$'
                                    THEN (e.payload->>'recurredFrom')::bigint END
 WHERE e.type = 'record.created'
   AND e.aggregate_type = 'record'
   AND e.aggregate_id = r.id
   AND src.account_id = r.account_id
   AND src.id <> r.id
   AND r.recurred_from_id IS NULL;

-- section: 0204_search_vector_field_values
CREATE OR REPLACE FUNCTION public.record_search_values(d jsonb)
RETURNS jsonb
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT COALESCE(jsonb_object_agg(e.k, e.v), '{}'::jsonb)
    FROM jsonb_each(CASE WHEN jsonb_typeof(d) = 'object' THEN d ELSE '{}'::jsonb END) AS e(k, v)
   WHERE left(e.k, 1) <> '_'
      OR e.k IN ('_planfixDescription', '_weeekDescription')
$$;

COMMENT ON FUNCTION public.record_search_values(jsonb) IS
  'Поля записи для полнотекстового поиска: без служебных ключей «_…» (кроме описаний Planfix/Weeek). См. 0204, search.ts.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_attribute a
      JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = 'public.records'::regclass
       AND a.attname = 'search_vector'
       AND NOT a.attisdropped
       AND pg_get_expr(d.adbin, d.adrelid) LIKE '%record_search_values%'
  ) THEN
    DROP INDEX IF EXISTS idx_records_search_vector;
    ALTER TABLE records DROP COLUMN IF EXISTS search_vector;
    ALTER TABLE records ADD COLUMN search_vector tsvector
      GENERATED ALWAYS AS (
        setweight(to_tsvector('russian', coalesce(title, '')), 'A') ||
        setweight(jsonb_to_tsvector('russian', public.record_search_values(coalesce(data, '{}'::jsonb)), '["string", "numeric"]'), 'B')
      ) STORED;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_records_search_vector
  ON records USING GIN (search_vector);

COMMENT ON COLUMN records.search_vector IS
  'Полнотекстовый индекс: title (вес A) + значения полей data без ключей и служебных «_…» (вес B), см. 0204 и search.ts. GENERATED — не заполнять руками.';

-- section: 0208_dev_wiki_empty_nodes
CREATE TABLE IF NOT EXISTS dev_wiki_empty_0208 (
  page_id    BIGINT PRIMARY KEY,
  account_id BIGINT NOT NULL,
  title      TEXT NOT NULL,
  page       JSONB NOT NULL,
  favorites  JSONB NOT NULL DEFAULT '[]'::jsonb,
  weeek_map  JSONB NOT NULL DEFAULT '[]'::jsonb,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_wiki_empty_0208 IS
  'Решение владельца 21.10.2026: пустые узлы вики Разработки, удалённые 0208 (строки целиком — для отката).';

CREATE OR REPLACE FUNCTION pg_temp.weeek_map_of(pid bigint) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  IF to_regclass('public.weeek_kb_map') IS NULL THEN RETURN '[]'::jsonb; END IF;
  EXECUTE 'SELECT COALESCE(jsonb_agg(to_jsonb(m)), ''[]''::jsonb) FROM weeek_kb_map m WHERE m.page_id = $1'
    INTO r USING pid;
  RETURN r;
END $$;

WITH empty_nodes AS (
  SELECT p.*
    FROM dev_wiki_pages p
   WHERE btrim(p.title) IN ('Новая страница', 'Новая папка', 'Без названия')
     AND NOT EXISTS (
       SELECT 1
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.blocks) = 'array' THEN p.blocks ELSE '[]'::jsonb END) b
        WHERE COALESCE(b->>'type', 'text') <> 'text'
           OR COALESCE(b->>'html', '') ~* '<(img|iframe|video|audio|embed|object|table)\M'
           OR regexp_replace(
                regexp_replace(COALESCE(b->>'html', ''), '<[^>]*>', '', 'g'),
                '&nbsp;|&#160;|\s', '', 'g') <> ''
     )
     AND NOT EXISTS (SELECT 1 FROM dev_wiki_pages c WHERE c.parent_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM dev_wiki_empty_0208 j WHERE (j.page->>'parent_id')::bigint = p.id)
     AND NOT EXISTS (SELECT 1 FROM dev_wiki_attachments a WHERE a.page_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM dev_wiki_images i WHERE i.page_id = p.id)
),
saved AS (
  INSERT INTO dev_wiki_empty_0208 (page_id, account_id, title, page, favorites, weeek_map)
  SELECT e.id, e.account_id, e.title, to_jsonb(e),
         COALESCE((SELECT jsonb_agg(to_jsonb(f)) FROM dev_wiki_favorites f WHERE f.page_id = e.id), '[]'::jsonb),
         pg_temp.weeek_map_of(e.id)
    FROM empty_nodes e
  ON CONFLICT (page_id) DO NOTHING
  RETURNING page_id
)
DELETE FROM dev_wiki_pages p
 USING saved s
 WHERE p.id = s.page_id;

-- section: 0211_dev_task_taker_backfill
CREATE TABLE IF NOT EXISTS dev_task_taker_backfill_0211 (
  record_id     BIGINT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  log_action_id BIGINT,
  applied_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_task_taker_backfill_0211 IS
  'Решение владельца 21.10.2026: задачам «Разработки» «В работе» без исполнителя назначен автор (0211). Для отката.';

WITH takers AS (
  SELECT r.id AS record_id, r.author_id AS user_id,
         NULLIF(btrim(COALESCE(u.name, '') || ' ' || COALESCE(u.surname, '')), '') AS name
    FROM records r
    JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
    JOIN statuses st ON st.id = r.status_id AND st.key = 'in_progress'
    JOIN users u ON u.id = r.author_id
   WHERE r.deleted_at IS NULL
     AND r.data->>'_dev' = 'true'
     AND u.kind <> 'client'
     AND COALESCE(u.status, 'active') = 'active'
     AND NOT EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = 'assignee')
),
assigned AS (
  INSERT INTO record_assignees (record_id, user_id, role)
  SELECT record_id, user_id, 'assignee' FROM takers
  ON CONFLICT DO NOTHING
  RETURNING record_id, user_id
),
logged AS (
  INSERT INTO record_actions (record_id, author_id, type, text, payload)
  SELECT t.record_id, NULL, 'system',
         'назначен исполнитель: ' || COALESCE(t.name, 'Пользователь ' || t.user_id)
           || ' — автор задачи (правило «взял в работу» распространено на Разработку)',
         jsonb_build_object('kind', 'assignee', 'action', 'added', 'userId', t.user_id, 'role', 'assignee',
                            'reason', 'took_in_progress', 'backfill', '0211')
    FROM takers t
    JOIN assigned a ON a.record_id = t.record_id AND a.user_id = t.user_id
  RETURNING id, record_id
)
INSERT INTO dev_task_taker_backfill_0211 (record_id, user_id, log_action_id)
SELECT t.record_id, t.user_id, l.id
  FROM takers t
  JOIN logged l ON l.record_id = t.record_id
ON CONFLICT (record_id) DO NOTHING;

-- section: 0212_project_progress_field_retired
UPDATE fields f
   SET options = COALESCE(f.options, '{}'::jsonb)
                 || jsonb_build_object('hidden', true, 'retired', true, '_hiddenBy', '0212_project_progress_manual')
  FROM object_types ot
 WHERE ot.id = f.object_type_id
   AND ot.key = 'project'
   AND f.key = 'progress'
   AND COALESCE(f.options->>'retired', '') <> 'true';

-- section: 0213_dev_wiki_admin_only
ALTER TABLE dev_wiki_pages ADD COLUMN IF NOT EXISTS admin_only boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_admin_only
  ON dev_wiki_pages (account_id, id) WHERE admin_only;

CREATE TABLE IF NOT EXISTS dev_wiki_admin_only_0213 (
  page_id    bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  title      text NOT NULL,
  marked_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE dev_wiki_admin_only_0213 IS
  'Журнал 0213: страницы вики, помеченные «только администраторам» миграцией (GitLab #134). Откат — в шапке миграции.';

WITH marked AS (
  UPDATE dev_wiki_pages
     SET admin_only = true
   WHERE NOT admin_only
     AND title IN ('Доступы', 'API credentials', 'Key store', 'API keys', 'Secrets')
  RETURNING id, account_id, title
)
INSERT INTO dev_wiki_admin_only_0213 (page_id, account_id, title)
SELECT id, account_id, title FROM marked
ON CONFLICT (page_id) DO NOTHING;

-- section: 0216_perf_indexes_time_windows
CREATE INDEX IF NOT EXISTS idx_records_acct_type_due
  ON records (account_id, object_type_id, due_at)
  WHERE due_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_records_acct_due
  ON records (account_id, due_at)
  WHERE due_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_records_acct_type_created
  ON records (account_id, object_type_id, created_at);

CREATE INDEX IF NOT EXISTS idx_record_assignees_user_record
  ON record_assignees (user_id, record_id);

-- section: 0217_email_brand
ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS brand TEXT;

ALTER TABLE email_messages DROP CONSTRAINT IF EXISTS email_messages_brand_check;
ALTER TABLE email_messages ADD CONSTRAINT email_messages_brand_check
  CHECK (brand IS NULL OR brand ~ '^[a-z0-9][a-z0-9_-]{0,31}$');

-- section: 0218_wiki_credentials_restriction
CREATE OR REPLACE FUNCTION wiki_credentials_title_restricted(title_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT btrim(title_text) ~* '^(доступы([[:space:]].*)?|тестовый[[:space:]]+(LDAP|стенд)|реестр[[:space:]]+"?клиент[[:space:]]*[-=]>[[:space:]]*версия"?|api credentials|key store|api keys|secrets)$'
$$;

CREATE TABLE IF NOT EXISTS wiki_credentials_restriction_0218 (
  page_id bigint PRIMARY KEY,
  marked_at timestamptz NOT NULL DEFAULT now()
);
WITH changed AS (
  UPDATE dev_wiki_pages SET admin_only=true
    WHERE NOT admin_only AND wiki_credentials_title_restricted(title)
    RETURNING id
)
INSERT INTO wiki_credentials_restriction_0218 (page_id)
SELECT id FROM changed ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION wiki_restrict_credentials_title()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF wiki_credentials_title_restricted(NEW.title) THEN
    NEW.admin_only := true;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS wiki_credentials_restriction ON dev_wiki_pages;
CREATE TRIGGER wiki_credentials_restriction
BEFORE INSERT OR UPDATE OF title, admin_only ON dev_wiki_pages
FOR EACH ROW EXECUTE FUNCTION wiki_restrict_credentials_title();

-- section: 0230_closed_cards_to_final_column
CREATE TABLE IF NOT EXISTS board_final_cards_0230 (
  location_id    BIGINT PRIMARY KEY REFERENCES record_locations(id) ON DELETE CASCADE,
  record_id      BIGINT NOT NULL,
  board_id       BIGINT NOT NULL,
  from_column_id BIGINT NOT NULL,
  to_column_id   BIGINT NOT NULL,
  moved_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE board_final_cards_0230 IS
  'GitLab #15/#27: закрытые задачи без колонки своего статуса, перенесённые 0230 в колонку завершения (из какой колонки — для отката).';

WITH candidates AS (
  SELECT l.id AS location_id, l.record_id, l.board_id, l.column_id AS from_column_id, col.id AS to_column_id
    FROM record_locations l
    JOIN boards b ON b.id = l.board_id
     AND b.move_on_status AND b.closed_at IS NULL AND b.archived_at IS NULL
    JOIN board_columns cur ON cur.id = l.column_id
    JOIN records r ON r.id = l.record_id AND r.deleted_at IS NULL
    JOIN statuses st ON st.id = r.status_id AND st.active = FALSE
    JOIN LATERAL (
      SELECT c2.id FROM board_columns c2
       WHERE c2.board_id = l.board_id AND c2.stage IN ('done', 'cancelled')
       ORDER BY c2.stage = CASE WHEN st.key = 'cancelled' THEN 'cancelled' ELSE 'done' END DESC,
                c2.position, c2.id
       LIMIT 1
    ) col ON TRUE
   WHERE cur.stage NOT IN ('done', 'cancelled')
     AND NOT EXISTS (SELECT 1 FROM board_columns own WHERE own.board_id = l.board_id AND own.status_key = st.key)
),
saved AS (
  INSERT INTO board_final_cards_0230 (location_id, record_id, board_id, from_column_id, to_column_id)
  SELECT location_id, record_id, board_id, from_column_id, to_column_id FROM candidates
  ON CONFLICT (location_id) DO NOTHING
  RETURNING location_id, to_column_id
)
UPDATE record_locations l
   SET column_id = s.to_column_id
  FROM saved s
 WHERE l.id = s.location_id;

-- section: 0231_dev_wiki_hide_key_material
CREATE TABLE IF NOT EXISTS dev_wiki_key_pages_0231 (
  page_id    bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  title      text NOT NULL,
  marked_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE dev_wiki_key_pages_0231 IS
  'Журнал 0231: страницы вики с ключевым материалом, помеченные «только администраторам» (GitLab #26, #134). Откат — в шапке миграции.';

WITH marked AS (
  UPDATE dev_wiki_pages
     SET admin_only = true
   WHERE NOT admin_only
     AND (blocks::text ~ 'BEGIN [A-Z ]*PRIVATE KEY'
          OR blocks::text ~ 'MII[A-Za-z0-9+/]{60,}'
          OR blocks::text ~ '(sk-[A-Za-z0-9_\-]{20,}|AIza[0-9A-Za-z_\-]{30,}|ghp_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_\-]{20,}|xox[bp]-[A-Za-z0-9-]{20,})')
  RETURNING id, account_id, title
)
INSERT INTO dev_wiki_key_pages_0231 (page_id, account_id, title)
SELECT id, account_id, title FROM marked
ON CONFLICT (page_id) DO NOTHING;

-- section: 0240_git_repos_events
CREATE TABLE IF NOT EXISTS git_repos (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider            text   NOT NULL DEFAULT 'gitlab'
                        CHECK (provider IN ('gitlab', 'github', 'gitverse', 'other')),
  base_url            text   NOT NULL CHECK (base_url ~ '^https?://[^/]+$'),
  project_path        text   NOT NULL CHECK (project_path <> '' AND project_path !~ '^/|/$'),
  external_id         bigint,
  default_branch      text,
  title               text   NOT NULL DEFAULT '',
  is_primary          boolean NOT NULL DEFAULT false,
  signing_secret_enc  text   NOT NULL DEFAULT '',
  token_secret_enc    text   NOT NULL DEFAULT '',
  origin              text   NOT NULL DEFAULT 'manual',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE git_repos IS
  'Репозитории кода аккаунта. Ссылки на коммиты/MR/пайплайны строятся из base_url + project_path, в записях не хранятся (GitLab #162, #163).';
COMMENT ON COLUMN git_repos.origin IS
  'Откуда строка: 0240 (основной репозиторий), 0242 (из ссылок data._commits), webhook, manual.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_git_repos_location
  ON git_repos (account_id, lower(base_url), lower(project_path));
CREATE UNIQUE INDEX IF NOT EXISTS uq_git_repos_primary
  ON git_repos (account_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS idx_git_repos_external
  ON git_repos (account_id, provider, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS git_repo_aliases (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  repo_id       bigint NOT NULL REFERENCES git_repos(id) ON DELETE CASCADE,
  base_url      text   NOT NULL CHECK (base_url ~ '^https?://[^/]+$'),
  project_path  text   NOT NULL,
  note          text   NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_git_repo_aliases_location
  ON git_repo_aliases (account_id, lower(base_url), lower(project_path));

CREATE TABLE IF NOT EXISTS git_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  repo_id       bigint REFERENCES git_repos(id) ON DELETE SET NULL,
  provider      text   NOT NULL DEFAULT 'gitlab',
  delivery_id   text   NOT NULL,
  event_kind    text   NOT NULL DEFAULT '',
  event_name    text   NOT NULL DEFAULT '',
  payload       jsonb  NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  attempts      integer NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  applied_at    timestamptz,
  error         text,
  result        jsonb
);

COMMENT ON TABLE git_events IS
  'Журнал доставок вебхука Git: повтор с тем же delivery_id не обрабатывается; необработанное повторяет worker (GitLab #162).';

CREATE UNIQUE INDEX IF NOT EXISTS uq_git_events_delivery
  ON git_events (account_id, provider, delivery_id);
CREATE INDEX IF NOT EXISTS idx_git_events_pending
  ON git_events (received_at) WHERE applied_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_git_events_recent
  ON git_events (account_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_git_events_repo_kind
  ON git_events (repo_id, event_kind, id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['git_repos', 'git_repo_aliases', 'git_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''app.current_account'', true)::bigint)
         WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0241_git_links
CREATE TABLE IF NOT EXISTS git_links (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id       bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id        bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  repo_id          bigint NOT NULL REFERENCES git_repos(id),
  kind             text   NOT NULL CHECK (kind IN ('commit', 'branch', 'mr')),
  ref              text   NOT NULL CHECK (ref <> ''),
  title            text   NOT NULL DEFAULT '',
  author           text,
  agent            text,
  agent_user_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  created_by       bigint REFERENCES users(id) ON DELETE SET NULL,
  source           text   NOT NULL DEFAULT 'manual'
                     CHECK (source IN ('webhook', 'manual', 'agent', 'migration')),
  state            text,
  target_branch    text,
  head_sha         text,
  landed_at        timestamptz,
  landed_event_id  bigint,
  notified_at      timestamptz,
  missing          boolean NOT NULL DEFAULT false,
  legacy           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT git_links_commit_sha CHECK (kind <> 'commit' OR ref ~ '^[0-9a-f]{7,40}$'),
  CONSTRAINT git_links_mr_state CHECK (state IS NULL OR state IN ('opened', 'draft', 'merged', 'closed'))
);

COMMENT ON TABLE git_links IS
  'Связь записи с кодом: коммит, ветка, MR. URL не хранится — строится из git_repos (GitLab #163).';

CREATE UNIQUE INDEX IF NOT EXISTS uq_git_links_ref ON git_links (record_id, repo_id, kind, ref);
CREATE INDEX IF NOT EXISTS idx_git_links_repo_ref ON git_links (repo_id, kind, ref);
CREATE INDEX IF NOT EXISTS idx_git_links_landed ON git_links (repo_id, landed_event_id) WHERE landed_event_id IS NOT NULL;

ALTER TABLE git_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE git_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON git_links;
CREATE POLICY account_isolation ON git_links
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON git_links TO avateam_app;
  END IF;
END $$;

-- section: 0243_git_pipelines
CREATE TABLE IF NOT EXISTS git_pipelines (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  repo_id       bigint NOT NULL REFERENCES git_repos(id) ON DELETE CASCADE,
  external_id   bigint NOT NULL,
  ref           text   NOT NULL DEFAULT '',
  sha           text   NOT NULL CHECK (sha ~ '^[0-9a-f]{7,40}$'),
  status        text   NOT NULL,
  source        text   NOT NULL DEFAULT '',
  mr_iid        integer,
  started_at    timestamptz,
  finished_at   timestamptz,
  event_id      bigint,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE git_pipelines IS
  'Пайплайны GitLab по событиям вебхука: последний по коммитам/MR задачи — флаг на карточке (GitLab #164).';

CREATE UNIQUE INDEX IF NOT EXISTS uq_git_pipelines_ext ON git_pipelines (repo_id, external_id);
CREATE INDEX IF NOT EXISTS idx_git_pipelines_sha ON git_pipelines (repo_id, sha);
CREATE INDEX IF NOT EXISTS idx_git_pipelines_mr ON git_pipelines (repo_id, mr_iid) WHERE mr_iid IS NOT NULL;

ALTER TABLE git_pipelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE git_pipelines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON git_pipelines;
CREATE POLICY account_isolation ON git_pipelines
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON git_pipelines TO avateam_app;
  END IF;
END $$;

-- section: 0244_git_deployments
CREATE TABLE IF NOT EXISTS git_deployments (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id         bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  repo_id            bigint NOT NULL REFERENCES git_repos(id) ON DELETE CASCADE,
  external_id        bigint NOT NULL,
  environment        text   NOT NULL,
  tier               text   NOT NULL DEFAULT '',
  status             text   NOT NULL,
  sha                text   NOT NULL CHECK (sha ~ '^[0-9a-f]{7,40}$'),
  ref                text   NOT NULL DEFAULT '',
  job_id             bigint,
  push_event_id      bigint,
  status_changed_at  timestamptz,
  event_id           bigint,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE git_deployments IS
  'Выкладки по событиям deployment вебхука GitLab (GitLab #165).';

CREATE UNIQUE INDEX IF NOT EXISTS uq_git_deployments_ext ON git_deployments (repo_id, external_id);
CREATE INDEX IF NOT EXISTS idx_git_deployments_env ON git_deployments (repo_id, environment, status, push_event_id);

CREATE TABLE IF NOT EXISTS git_record_deliveries (
  account_id            bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id             bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  repo_id               bigint NOT NULL REFERENCES git_repos(id) ON DELETE CASCADE,
  environment           text   NOT NULL,
  stage                 text   NOT NULL,
  deployment_id         bigint REFERENCES git_deployments(id) ON DELETE SET NULL,
  sha                   text,
  deployed_at           timestamptz,
  push_event_id         bigint,
  failed_deployment_id  bigint REFERENCES git_deployments(id) ON DELETE SET NULL,
  failed_sha            text,
  failed_at             timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, repo_id, environment)
);

COMMENT ON TABLE git_record_deliveries IS
  'Где выложен код задачи: последняя успешная выкладка и последняя неудачная по окружению (GitLab #165).';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['git_deployments', 'git_record_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''app.current_account'', true)::bigint)
         WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0250_rls_remaining_account_tables
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'account_settings', 'agent_api_keys_0207', 'agent_block_0207',
    'boards_archived_0209', 'bug_reports', 'dashboards',
    'dev_empty_project_0215', 'dev_wiki_admin_only_0213', 'dev_wiki_empty_0208',
    'email_imap_accounts', 'report_metrics',
    'report_subscriptions', 'signup_requests', 'dev_wiki_key_pages_0231'
  ] LOOP
    IF to_regclass(format('public.%I', target)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
      IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = target
          AND policyname = 'audit_account_isolation'
      ) THEN
        EXECUTE format(
          'CREATE POLICY audit_account_isolation ON public.%I
           USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
           WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)',
          target
        );
      END IF;
    END IF;
  END LOOP;
  FOREACH target IN ARRAY ARRAY['fin_accounts', 'fin_categories', 'fin_operations', 'fin_sync_state'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = target
        AND policyname = 'audit_finance_owner'
    ) THEN
      EXECUTE format(
        'CREATE POLICY audit_finance_owner ON public.%I
         USING (NULLIF(current_setting(''app.current_account'', true), '''')::bigint > 0
           AND NULLIF(current_setting(''app.current_account'', true), '''')::bigint =
               NULLIF(current_setting(''app.finance_owner_account'', true), '''')::bigint)
         WITH CHECK (NULLIF(current_setting(''app.current_account'', true), '''')::bigint > 0
           AND NULLIF(current_setting(''app.current_account'', true), '''')::bigint =
               NULLIF(current_setting(''app.finance_owner_account'', true), '''')::bigint)',
        target
      );
    END IF;
  END LOOP;
END $$;

-- section: 0251_personal_two_factor
CREATE TABLE IF NOT EXISTS user_two_factor (
  user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  secret_enc text,
  pending_secret_enc text,
  pending_expires_at timestamptz,
  enabled_at timestamptz,
  last_step bigint NOT NULL DEFAULT -1,
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  failures integer NOT NULL DEFAULT 0,
  failure_window_at timestamptz,
  CHECK (enabled_at IS NULL OR secret_enc LIKE 'enc:v1:%')
);
ALTER TABLE user_two_factor ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_two_factor FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON user_two_factor;
CREATE POLICY account_isolation ON user_two_factor
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

-- section: 0252_mailbox_mirrors
CREATE TABLE IF NOT EXISTS email_mailbox_mirrors (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  viewer_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id BIGINT NOT NULL REFERENCES email_imap_accounts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, viewer_id, source_id)
);
CREATE TABLE IF NOT EXISTS email_mailbox_mirror_reads (
  mirror_id BIGINT NOT NULL REFERENCES email_mailbox_mirrors(id) ON DELETE CASCADE,
  message_id BIGINT NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  is_read BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (mirror_id, message_id)
);
ALTER TABLE email_mailbox_mirrors ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_mailbox_mirrors FORCE ROW LEVEL SECURITY;
ALTER TABLE email_mailbox_mirror_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_mailbox_mirror_reads FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='email_mailbox_mirrors' AND policyname='account_isolation') THEN
    CREATE POLICY account_isolation ON email_mailbox_mirrors
      USING (account_id = NULLIF(current_setting('app.current_account', true),'')::bigint)
      WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true),'')::bigint);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='email_mailbox_mirror_reads' AND policyname='account_isolation') THEN
    CREATE POLICY account_isolation ON email_mailbox_mirror_reads
      USING (EXISTS (SELECT 1 FROM email_mailbox_mirrors v WHERE v.id=mirror_id))
      WITH CHECK (EXISTS (SELECT 1 FROM email_mailbox_mirrors v WHERE v.id=mirror_id));
  END IF;
END $$;

-- section: 0253_mcp_key_scopes
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS role_limit text
  CHECK (role_limit IN ('member','admin'));
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS allowed_tools text[];
COMMENT ON COLUMN api_keys.role_limit IS
  'Потолок роли MCP: member/admin; NULL у старых ключей означает роль владельца.';
COMMENT ON COLUMN api_keys.allowed_tools IS
  'Явный список инструментов; пустой массив запрещает все, NULL у старых ключей разрешает все.';

-- section: 0254_dev_wiki_secret_content
CREATE OR REPLACE FUNCTION wiki_fold_case(t text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $fn$
  SELECT lower(translate(t, 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ', 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'))
$fn$;

CREATE OR REPLACE FUNCTION wiki_credentials_title_restricted(title_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $fn$
  SELECT btrim(wiki_fold_case(title_text)) ~ '^(доступы([[:space:]].*)?|тестовый[[:space:]]+(ldap|стенд)|реестр[[:space:]]+"?клиент[[:space:]]*([-=]>|→)[[:space:]]*версия"?|api credentials|key store|api keys|secrets)$'
$fn$;

CREATE OR REPLACE FUNCTION wiki_secret_marks(body text)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE STRICT AS $fn$
DECLARE
  label constant text :=
    '(^|[^a-z0-9])(парол[ьяи]|password|passwd|pass|pwd|токен|token|секрет|secret|api[ _-]?key|api[ -]?ключ|ключ[ ]+api)';
  strong constant text := '(^|[^a-z0-9])(парол[ьяи]|password|токен|token)';
  qual constant text := '([[:space:]]+(от|для|к|for|of|to)([[:space:]]+[^[:space:]:=<>"\\—–-]{1,30}){1,4})?';
  gap constant text := '([[:space:]]|&nbsp;|&quot;|\\[nrt"]|''|</?[a-z][^>]*>)*';
  sep constant text := '([:=—–]|[[:space:]]-[[:space:]]|[[:space:]](is|равен|равно)[[:space:]])';
  val constant text := '(?=[^[:space:]<&"\\]{4,})[^[:space:]<&"\\]*[0-9!#$%+?@^_~|=]';
  bare constant text :=
    '[[:space:]]+(?=[^[:space:]<&"\\]{6,})(?=[^[:space:]<&"\\]*[0-9])(?=[^[:space:]<&"\\]*[a-zа-яё])[^[:space:]<&"\\]+';
  raw_patterns constant text[] := ARRAY[
    'BEGIN [A-Z ]*PRIVATE KEY',
    'MII[A-Za-z0-9+/]{60,}',
    '(sk-[A-Za-z0-9_\-]{20,}|AIza[0-9A-Za-z_\-]{30,}|ghp_[A-Za-z0-9]{30,}|glpat-[A-Za-z0-9_\-]{20,}|xox[bp]-[A-Za-z0-9-]{20,})',
    'AKIA[0-9A-Z]{16}',
    'eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}',
    '[A-Za-z][A-Za-z0-9+.-]*://[^/[:space:]:@"<\\]+:[^/[:space:]@"<\\]+@',
    '(^|[^0-9])[0-9]{8,10}:[A-Za-z0-9_-]{35}'
  ];
  low_patterns constant text[] := ARRAY[
    'bearer[[:space:]]+[a-z0-9._~+/=-]{20,}',
    label || qual || '([[:space:]]|&nbsp;|&quot;|\\"|''|</?[a-z][^>]*>)*' || sep || gap || val,
    strong || bare,
    label || '[[:space:]]*(</?(strong|b|em|i|u|span|code|p)( [^>]*)?>[[:space:]]*)*'
      || '</t[dh]>[[:space:]]*<t[dh]( [^>]*)?>' || gap || val,
    '<th( [^>]*)?>([[:space:]]|&nbsp;|<[^>]+>)*(логин[[:space:]]*/[[:space:]]*)?'
      || '(парол[ьяи]|password|pass|pwd|токен|token|секрет|secret|api[ _-]?key)([[:space:]]|&nbsp;|<[^>]+>)*</th>'
  ];
  low constant text := wiki_fold_case(body);
  p text;
  marks text[] := '{}';
BEGIN
  FOREACH p IN ARRAY raw_patterns LOOP
    marks := marks || ARRAY(SELECT m[1] FROM regexp_matches(body, '(' || p || ')', 'g') AS m);
  END LOOP;
  FOREACH p IN ARRAY low_patterns LOOP
    marks := marks || ARRAY(SELECT m[1] FROM regexp_matches(low, '(' || p || ')', 'g') AS m);
  END LOOP;
  RETURN marks;
END
$fn$;

CREATE OR REPLACE FUNCTION wiki_text_has_secret(body text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $fn$
  SELECT cardinality(wiki_secret_marks(body)) > 0
$fn$;

CREATE OR REPLACE FUNCTION wiki_page_secret_marks(title text, blocks jsonb)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $fn$
  SELECT wiki_secret_marks(coalesce(title, '')) || wiki_secret_marks(coalesce(blocks::text, ''))
$fn$;

CREATE OR REPLACE FUNCTION wiki_secret_file_name(filename text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $fn$
  SELECT wiki_fold_case(filename) ~ '(^|[/\\])(\.env(\..*)?|.*\.env|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|ovpn)|credentials\.json|service[-_]account.*\.json)$'
$fn$;

CREATE TABLE IF NOT EXISTS dev_wiki_secret_pages_0254 (
  page_id    bigint PRIMARY KEY,
  account_id bigint NOT NULL,
  title      text NOT NULL,
  marked_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE dev_wiki_secret_pages_0254 IS
  'Журнал 0254: страницы вики с секретом в названии или тексте, с названием доступов или с файлом ключей, помеченные «только администраторам» (GitLab #134). Откат — в шапке миграции.';
ALTER TABLE dev_wiki_secret_pages_0254 ENABLE ROW LEVEL SECURITY;
DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'dev_wiki_secret_pages_0254'
       AND policyname = 'audit_account_isolation'
  ) THEN
    CREATE POLICY audit_account_isolation ON dev_wiki_secret_pages_0254
      USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
      WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);
  END IF;
END
$do$;

WITH marked AS (
  UPDATE dev_wiki_pages p
     SET admin_only = true
   WHERE NOT p.admin_only
     AND p.id NOT IN (SELECT page_id FROM dev_wiki_secret_pages_0254)
     AND (cardinality(wiki_page_secret_marks(p.title, p.blocks)) > 0
          OR wiki_credentials_title_restricted(p.title)
          OR EXISTS (SELECT 1 FROM dev_wiki_attachments a
                      WHERE a.page_id = p.id AND wiki_secret_file_name(a.filename)))
  RETURNING p.id, p.account_id, p.title
)
INSERT INTO dev_wiki_secret_pages_0254 (page_id, account_id, title)
SELECT id, account_id, title FROM marked
ON CONFLICT (page_id) DO NOTHING;

CREATE OR REPLACE FUNCTION wiki_restrict_secret_content()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  fresh text[] := wiki_page_secret_marks(NEW.title, NEW.blocks);
BEGIN
  IF cardinality(fresh) > 0
     AND (TG_OP = 'INSERT' OR NOT fresh <@ wiki_page_secret_marks(OLD.title, OLD.blocks)) THEN
    NEW.admin_only := true;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS wiki_secret_content_restriction ON dev_wiki_pages;
CREATE TRIGGER wiki_secret_content_restriction
BEFORE INSERT OR UPDATE OF title, blocks ON dev_wiki_pages
FOR EACH ROW EXECUTE FUNCTION wiki_restrict_secret_content();

-- section: 0255_git_repo_default_main
UPDATE git_repos
   SET default_branch = 'main', updated_at = now()
 WHERE provider = 'gitlab'
   AND project_path = 'avateam/avateam'
   AND default_branch = 'feature/mail-imap-receiver';

-- section: 0256_fin_bdr_plan
CREATE TABLE IF NOT EXISTS fin_bdr_plan (
  account_id     bigint   NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  year           smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month          smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  section        text     NOT NULL CHECK (section IN ('income', 'expense')),
  article_ref    uuid     NOT NULL,
  article_title  text     NOT NULL DEFAULT '' CHECK (length(article_title) <= 300),
  amount         numeric(16, 2) NOT NULL,
  updated_by     bigint   REFERENCES users(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, year, section, article_ref, month)
);

COMMENT ON TABLE fin_bdr_plan IS
  'План БДР владельца по статьям управленческого плана счетов 1С и месяцам; факт — из 1С по запросу (GitLab #208).';

DO $$
BEGIN
  ALTER TABLE fin_bdr_plan ENABLE ROW LEVEL SECURITY;
  ALTER TABLE fin_bdr_plan FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON fin_bdr_plan;
  CREATE POLICY account_isolation ON fin_bdr_plan
    USING (account_id = current_setting('app.current_account', true)::bigint)
    WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON fin_bdr_plan TO avateam_app;
  END IF;
END $$;

-- section: 0257_crm_commercial_features
INSERT INTO fields(account_id,object_type_id,key,name,type,options,set_name,position)
SELECT ot.account_id,ot.id,f.key,f.name,f.type,f.options::jsonb,'CRM',COALESCE((SELECT max(position) FROM fields WHERE object_type_id=ot.id),0)+f.ord
FROM object_types ot CROSS JOIN (VALUES
 ('next_action','Следующее действие','text','{"placeholder":"Что сделать дальше по сделке"}',1),
 ('loss_reason','Причина проигрыша','text','{}',2),
 ('stagnation_days','Проверять застой через, дней','number','{"integer":true,"min":0,"max":365,"placeholder":"14; 0 — не напоминать"}',3),
 ('probability','Вероятность, %','number','{"min":0,"max":100}',4)
) f(key,name,type,options,ord) WHERE ot.key='deal'
  AND (f.key<>'probability' OR NOT EXISTS(SELECT 1 FROM fields configured
    WHERE configured.object_type_id=ot.id AND (configured.key='probability'
      OR translate(configured.name,'ВЕРОЯТНОСТЬ','вероятность') LIKE 'вероятность%')))
ON CONFLICT(object_type_id,key) DO NOTHING;

INSERT INTO fields(account_id,object_type_id,key,name,type,options,set_name,position)
SELECT ot.account_id,ot.id,'auto_lifecycle','Автоматически следить за сроком','checkbox','{}'::jsonb,'CRM',COALESCE((SELECT max(position) FROM fields WHERE object_type_id=ot.id),0)+1
FROM object_types ot WHERE ot.key='contract' ON CONFLICT(object_type_id,key) DO NOTHING;

INSERT INTO statuses(status_set_id,key,name,color,active,position)
SELECT ot.status_set_id,'expired','Истёк','#b45309',false,COALESCE((SELECT max(position) FROM statuses WHERE status_set_id=ot.status_set_id),0)+1
FROM object_types ot WHERE ot.key='contract' AND ot.status_set_id IS NOT NULL
ON CONFLICT(status_set_id,key) DO NOTHING;

CREATE TABLE IF NOT EXISTS crm_lifecycle_events (
 account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 record_id bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
 event_key text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,record_id,event_key)
);
ALTER TABLE crm_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_lifecycle_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON crm_lifecycle_events;
CREATE POLICY account_isolation ON crm_lifecycle_events USING(account_id=current_setting('app.current_account',true)::bigint) WITH CHECK(account_id=current_setting('app.current_account',true)::bigint);

INSERT INTO object_types(account_id,key,name,base,icon,position)
SELECT a.id,'meeting','Встреча','task','calendar',100 FROM accounts a
ON CONFLICT(account_id,key) DO NOTHING;
ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS crm_record_id bigint REFERENCES records(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS calendar_events_crm_record ON calendar_events(crm_record_id) WHERE crm_record_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS crm_meeting_participants (
 account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 meeting_id bigint NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
 user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 response text NOT NULL DEFAULT 'pending' CHECK(response IN ('pending','accepted','declined','tentative')),
 responded_at timestamptz,
 PRIMARY KEY(account_id,meeting_id,user_id)
);
ALTER TABLE crm_meeting_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_meeting_participants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON crm_meeting_participants;
CREATE POLICY account_isolation ON crm_meeting_participants USING(account_id=current_setting('app.current_account',true)::bigint) WITH CHECK(account_id=current_setting('app.current_account',true)::bigint);

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='avateam_app') THEN
  GRANT SELECT,INSERT,UPDATE,DELETE ON crm_lifecycle_events,crm_meeting_participants TO avateam_app;
 END IF;
END $$;

INSERT INTO fields(account_id,object_type_id,key,name,type,options,set_name,position)
SELECT ot.account_id,ot.id,f.key,f.name,f.type,'{}'::jsonb,'Общий',f.ord
FROM object_types ot CROSS JOIN (VALUES ('location','Место или ссылка','string',1),('all_day','Весь день','checkbox',2)) f(key,name,type,ord)
WHERE ot.key='meeting' ON CONFLICT(object_type_id,key) DO NOTHING;

CREATE TABLE IF NOT EXISTS crm_collections (
 account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 invoice_id bigint NOT NULL REFERENCES document_workflow_external_documents(id) ON DELETE CASCADE,
 record_id bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
 stage text NOT NULL DEFAULT 'none' CHECK(stage IN ('none','reminder','claim','court','written_off')),
 revision integer NOT NULL DEFAULT 0,
 task_id bigint REFERENCES records(id) ON DELETE SET NULL,
 writeoff_amount numeric(16,2) NOT NULL DEFAULT 0 CHECK(writeoff_amount>=0),
 reason text,
 updated_by bigint REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,invoice_id)
);
ALTER TABLE crm_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_collections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON crm_collections;
CREATE POLICY account_isolation ON crm_collections USING(account_id=current_setting('app.current_account',true)::bigint) WITH CHECK(account_id=current_setting('app.current_account',true)::bigint);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='avateam_app') THEN
 GRANT SELECT,INSERT,UPDATE,DELETE ON crm_collections TO avateam_app;
END IF; END $$;
ALTER TABLE crm_collections ADD COLUMN IF NOT EXISTS writeoff_previous_stage text;

-- section: 0258_task_templates
CREATE TABLE IF NOT EXISTS task_templates (
  id bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  body jsonb NOT NULL,
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_templates_account ON task_templates(account_id, id);
ALTER TABLE task_templates ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename='task_templates' AND policyname='task_templates_account') THEN
    CREATE POLICY task_templates_account ON task_templates
      USING(account_id = NULLIF(current_setting('app.current_account',true),'')::bigint)
      WITH CHECK(account_id = NULLIF(current_setting('app.current_account',true),'')::bigint);
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON task_templates TO avateam_app;
GRANT USAGE, SELECT ON SEQUENCE task_templates_id_seq TO avateam_app;

-- section: 0259_board_status_reconciliation
CREATE TABLE IF NOT EXISTS board_status_reconciliations (
  id bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL,
  board_id bigint NOT NULL,
  record_id bigint NOT NULL,
  from_column_id bigint NOT NULL,
  to_column_id bigint NOT NULL,
  actor_id bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  rolled_back_at timestamptz
);
CREATE INDEX IF NOT EXISTS board_reconcile_batch ON board_status_reconciliations(account_id,board_id,batch_id);
ALTER TABLE board_status_reconciliations ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename='board_status_reconciliations' AND policyname='board_reconcile_account') THEN
    CREATE POLICY board_reconcile_account ON board_status_reconciliations
      USING(account_id=NULLIF(current_setting('app.current_account',true),'')::bigint)
      WITH CHECK(account_id=NULLIF(current_setting('app.current_account',true),'')::bigint);
  END IF;
END $$;
GRANT SELECT,INSERT,UPDATE ON board_status_reconciliations TO avateam_app;
GRANT USAGE,SELECT ON SEQUENCE board_status_reconciliations_id_seq TO avateam_app;

-- section: 0260_helpdesk_routing_and_sla_warning
ALTER TABLE records ADD COLUMN IF NOT EXISTS helpdesk_responsible_id bigint REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE records ADD COLUMN IF NOT EXISTS sla_warning_at timestamptz;
ALTER TABLE records ADD COLUMN IF NOT EXISTS sla_warning_for timestamptz;
ALTER TABLE records ADD COLUMN IF NOT EXISTS sla_assigned_escalated_for timestamptz;
CREATE INDEX IF NOT EXISTS records_sla_warning ON records(sla_warning_at)
  WHERE sla_warning_at IS NOT NULL AND deleted_at IS NULL;
UPDATE records r SET sla_warning_at=r.sla_deadline_at-interval '15 minutes'
  FROM object_types ot WHERE ot.id=r.object_type_id AND ot.key='ticket'
    AND r.sla_warning_at IS NULL AND r.sla_deadline_at>now() AND r.deleted_at IS NULL;

-- section: 0261_notification_channels_schedule
ALTER TABLE notification_prefs
  ADD COLUMN IF NOT EXISTS channels JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS digest_time TEXT NOT NULL DEFAULT '09:00',
  ADD COLUMN IF NOT EXISTS digest_days SMALLINT[] NOT NULL DEFAULT ARRAY[1,2,3,4,5]::smallint[],
  ADD COLUMN IF NOT EXISTS digest_last_sent_at TIMESTAMPTZ;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS in_app BOOLEAN NOT NULL DEFAULT true;

-- section: 0262_permission_roles_audit
CREATE TABLE IF NOT EXISTS permission_roles (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'custom' CHECK (kind IN ('custom','agent')),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(account_id,key), UNIQUE(account_id,id)
);
CREATE TABLE IF NOT EXISTS permission_role_rules (
  permission_role_id BIGINT NOT NULL REFERENCES permission_roles(id) ON DELETE CASCADE,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  object_type_id BIGINT NOT NULL REFERENCES object_types(id) ON DELETE CASCADE,
  can_view BOOLEAN NOT NULL DEFAULT false,
  can_create BOOLEAN NOT NULL DEFAULT false,
  can_edit BOOLEAN NOT NULL DEFAULT false,
  can_delete BOOLEAN NOT NULL DEFAULT false,
  row_scope TEXT NOT NULL DEFAULT 'own' CHECK (row_scope IN ('all','own','team')),
  PRIMARY KEY(permission_role_id,object_type_id),
  FOREIGN KEY(account_id,permission_role_id) REFERENCES permission_roles(account_id,id)
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS permission_role_id BIGINT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='users_permission_role_account_fk') THEN
    ALTER TABLE users ADD CONSTRAINT users_permission_role_account_fk
      FOREIGN KEY(account_id,permission_role_id) REFERENCES permission_roles(account_id,id);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS permission_audit (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  target TEXT NOT NULL,
  before_value JSONB,
  after_value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS permission_audit_account_date ON permission_audit(account_id,created_at DESC,id DESC);
DO $$ DECLARE table_name TEXT; BEGIN
  FOREACH table_name IN ARRAY ARRAY['permission_roles','permission_role_rules','permission_audit'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',table_name);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I',table_name);
    EXECUTE format('CREATE POLICY account_isolation ON %I USING (account_id=NULLIF(current_setting(''app.current_account'',true),'''')::bigint) WITH CHECK (account_id=NULLIF(current_setting(''app.current_account'',true),'''')::bigint)',table_name);
  END LOOP;
END $$;
INSERT INTO permission_roles(account_id,key,name,kind)
SELECT id,'ai-agent','ИИ-агент','agent' FROM accounts ON CONFLICT(account_id,key) DO NOTHING;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='avateam_app') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON permission_roles,permission_role_rules,permission_audit TO avateam_app;
    GRANT USAGE,SELECT ON SEQUENCE permission_roles_id_seq,permission_audit_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0263_mail_leads_reply_templates
INSERT INTO object_types(account_id,key,name,base,icon,position)
SELECT id,'lead','Лид','task','user-round-plus',110 FROM accounts ON CONFLICT(account_id,key) DO NOTHING;
INSERT INTO fields(account_id,object_type_id,key,name,type,options,set_name,position)
SELECT ot.account_id,ot.id,f.key,f.name,'string','{}'::jsonb,'Общий',f.position
FROM object_types ot CROSS JOIN(VALUES('source','Источник',1),('email','Email',2),('phone','Телефон',3)) f(key,name,position)
WHERE ot.key='lead' ON CONFLICT(object_type_id,key) DO NOTHING;
CREATE TABLE IF NOT EXISTS email_reply_templates (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(account_id,user_id,name)
);
ALTER TABLE email_reply_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_reply_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON email_reply_templates;
CREATE POLICY account_isolation ON email_reply_templates
  USING(account_id=NULLIF(current_setting('app.current_account',true),'')::bigint)
  WITH CHECK(account_id=NULLIF(current_setting('app.current_account',true),'')::bigint);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='avateam_app') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON email_reply_templates TO avateam_app;
    GRANT USAGE,SELECT ON SEQUENCE email_reply_templates_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0264_comment_attachment_visibility
ALTER TABLE record_attachments ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false;
ALTER TABLE record_attachments ADD COLUMN IF NOT EXISTS is_draft boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS record_attachments_visibility ON record_attachments(record_id,is_draft,is_hidden);

-- section: 0265_mail_graph_grant
ALTER TABLE email_imap_accounts
  ADD COLUMN IF NOT EXISTS oauth_graph_refresh_token TEXT; -- шифрованный, только у ящиков Microsoft

-- section: 0266_fin_money_plan
CREATE TABLE IF NOT EXISTS fin_money_plan (
  account_id  bigint   NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  year        smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month       smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  section     text     NOT NULL CHECK (section IN ('income', 'expense')),
  item_ref    uuid     NOT NULL,
  item_title  text     NOT NULL DEFAULT '' CHECK (length(item_title) <= 300),
  amount      numeric(16, 2) NOT NULL,
  updated_by  bigint   REFERENCES users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, year, section, item_ref, month)
);

COMMENT ON TABLE fin_money_plan IS
  'План по деньгам владельца по статьям ДДС 1С и месяцам; факт — движение денег из 1С по запросу.';

DO $$
BEGIN
  ALTER TABLE fin_money_plan ENABLE ROW LEVEL SECURITY;
  ALTER TABLE fin_money_plan FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON fin_money_plan;
  CREATE POLICY account_isolation ON fin_money_plan
    USING (account_id = current_setting('app.current_account', true)::bigint)
    WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON fin_money_plan TO avateam_app;
  END IF;
END $$;

-- section: 0267_invoice_archive
ALTER TABLE document_workflow_external_documents
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT;

DO $$ BEGIN
  ALTER TABLE document_workflow_external_documents
    ADD CONSTRAINT document_workflow_external_archive_invoice_only
    CHECK (archived_at IS NULL OR kind = 'invoice');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- section: 0268_auth_audit_account_throttle
CREATE INDEX IF NOT EXISTS idx_auth_audit_lower_login_failed
  ON auth_audit (lower(login), created_at DESC)
  WHERE event = 'login_failed';

CREATE INDEX IF NOT EXISTS idx_auth_audit_lower_login_success_ip
  ON auth_audit (lower(login), ip, created_at DESC)
  WHERE event = 'login_success';

-- section: 0269_mail_send_claim
ALTER TABLE email_messages
  ADD COLUMN IF NOT EXISTS send_claimed_at timestamptz;

-- section: 0270_record_presence
CREATE TABLE IF NOT EXISTS record_visits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id bigint REFERENCES sessions(id) ON DELETE SET NULL,
  visit_id uuid NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  UNIQUE (account_id, visit_id)
);
CREATE INDEX IF NOT EXISTS record_visits_history ON record_visits(account_id, record_id, id DESC);
CREATE INDEX IF NOT EXISTS record_visits_active ON record_visits(account_id, record_id, last_seen_at DESC)
  WHERE left_at IS NULL;
ALTER TABLE record_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE record_visits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS record_visits_isolation ON record_visits;
CREATE POLICY record_visits_isolation ON record_visits
  USING (account_id=current_setting('app.current_account',true)::bigint)
  WITH CHECK (account_id=current_setting('app.current_account',true)::bigint);
GRANT SELECT,INSERT,UPDATE,DELETE ON record_visits TO avateam_app;
GRANT USAGE,SELECT ON SEQUENCE record_visits_id_seq TO avateam_app;

-- section: 0271_user_avatars
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data bytea;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_version bigint NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_avatar_data_chk') THEN
    ALTER TABLE users ADD CONSTRAINT users_avatar_data_chk CHECK (
      (avatar_data IS NULL AND avatar_hash IS NULL)
      OR (avatar_data IS NOT NULL AND avatar_hash IS NOT NULL
          AND octet_length(avatar_data) BETWEEN 1 AND 65536 AND avatar_hash ~ '^[a-f0-9]{64}$')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_avatar_version_chk') THEN
    ALTER TABLE users ADD CONSTRAINT users_avatar_version_chk CHECK (avatar_version>=0);
  END IF;
END $$;

-- section: 0272_user_profile_details
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS job_title text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS department text NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_display_size text NOT NULL DEFAULT 'normal';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_profile_contacts_chk') THEN
    ALTER TABLE users ADD CONSTRAINT users_profile_contacts_chk CHECK (
      char_length(phone)<=50 AND char_length(job_title)<=200 AND char_length(department)<=200
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_avatar_display_size_chk') THEN
    ALTER TABLE users ADD CONSTRAINT users_avatar_display_size_chk CHECK (avatar_display_size IN ('small','normal','large'));
  END IF;
END $$;

-- section: 0273_helpdesk_knowledge_space
ALTER TABLE dev_wiki_pages ADD COLUMN IF NOT EXISTS space text NOT NULL DEFAULT 'wiki';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'dev_wiki_pages'::regclass AND conname = 'dev_wiki_pages_space_check') THEN
    ALTER TABLE dev_wiki_pages ADD CONSTRAINT dev_wiki_pages_space_check CHECK (space IN ('wiki', 'helpdesk'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS dev_wiki_pages_account_space_order_idx
  ON dev_wiki_pages (account_id, space, position, id);

-- section: 0274_phone_call_events
CREATE TABLE IF NOT EXISTS phone_call_events (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain text NOT NULL,
  session_id text NOT NULL,
  event_key text NOT NULL,
  event_type text NOT NULL CHECK(event_type IN ('incoming','outbound','internal')),
  state text NOT NULL CHECK(state IN ('new','calling','connected','disconnected','end')),
  original_timestamp text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  from_number text NOT NULL,
  request_number text NOT NULL,
  from_pin text,
  request_pin text,
  disconnect_reason text,
  recording_available boolean NOT NULL DEFAULT false,
  PRIMARY KEY(account_id, domain, session_id, event_key)
);
CREATE INDEX IF NOT EXISTS phone_call_events_session ON phone_call_events(account_id,domain,session_id,occurred_at);
ALTER TABLE phone_call_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE phone_call_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS phone_call_events_isolation ON phone_call_events;
CREATE POLICY phone_call_events_isolation ON phone_call_events
  USING(account_id=current_setting('app.current_account',true)::bigint)
  WITH CHECK(account_id=current_setting('app.current_account',true)::bigint);
REVOKE UPDATE,DELETE,TRUNCATE ON phone_call_events FROM avateam_app;
GRANT SELECT,INSERT ON phone_call_events TO avateam_app;

-- section: 0275_whats_new
CREATE TABLE IF NOT EXISTS app_releases (
  version text PRIMARY KEY CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  released_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_changes (
  slug text PRIMARY KEY,
  section text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('new', 'fix')),
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 600),
  roles text[] NOT NULL DEFAULT '{}',
  deployed_at timestamptz NOT NULL DEFAULT now(),
  release_version text REFERENCES app_releases(version)
);
CREATE INDEX IF NOT EXISTS app_changes_deployed ON app_changes (deployed_at);
CREATE INDEX IF NOT EXISTS app_changes_pending ON app_changes (release_version) WHERE release_version IS NULL;

INSERT INTO app_releases (version, released_at) VALUES ('0.0.4', '2026-10-10T00:00:00Z')
  ON CONFLICT (version) DO NOTHING;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON app_releases, app_changes FROM avateam_app;
GRANT SELECT ON app_releases, app_changes TO avateam_app;

ALTER TABLE users ADD COLUMN IF NOT EXISTS changelog_seen_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS changelog_shown_at timestamptz;
ALTER TABLE users ALTER COLUMN changelog_seen_at SET DEFAULT now();

-- section: 0276_calendar_external_snapshots
ALTER TABLE calendar_accounts ADD COLUMN IF NOT EXISTS sync_revision bigint NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS calendar_accounts_snapshot_owner
  ON calendar_accounts (account_id, user_id, id);

CREATE TABLE IF NOT EXISTS calendar_external_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL,
  user_id bigint NOT NULL,
  calendar_account_id bigint NOT NULL,
  source_revision bigint NOT NULL CHECK (source_revision > 0),
  window_from timestamptz NOT NULL,
  window_to timestamptz NOT NULL,
  events jsonb,
  synced_at timestamptz,
  last_requested_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_attempt_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  last_error text CHECK (length(last_error) <= 500),
  CONSTRAINT calendar_snapshot_owner_fk
    FOREIGN KEY (account_id, user_id, calendar_account_id)
    REFERENCES calendar_accounts (account_id, user_id, id) ON DELETE CASCADE,
  CONSTRAINT calendar_snapshot_window CHECK (
    isfinite(window_from) AND isfinite(window_to)
    AND window_from < window_to AND window_to - window_from <= interval '403 days'
    AND (window_from AT TIME ZONE 'UTC') = date_trunc('day', window_from AT TIME ZONE 'UTC')
    AND (window_to AT TIME ZONE 'UTC') = date_trunc('day', window_to AT TIME ZONE 'UTC')
  ),
  CONSTRAINT calendar_snapshot_payload CHECK (
    events IS NULL OR CASE WHEN jsonb_typeof(events) = 'array'
      THEN jsonb_array_length(events) <= 5000 AND octet_length(events::text) <= 5242880
      ELSE false END
  ),
  CONSTRAINT calendar_snapshot_success CHECK ((events IS NULL) = (synced_at IS NULL)),
  CONSTRAINT calendar_snapshot_lease CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  UNIQUE (calendar_account_id, source_revision, window_from, window_to)
);
CREATE INDEX IF NOT EXISTS calendar_snapshots_owner
  ON calendar_external_snapshots (account_id, user_id, calendar_account_id);
CREATE INDEX IF NOT EXISTS calendar_snapshots_due
  ON calendar_external_snapshots (next_attempt_at, id) WHERE next_attempt_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS calendar_snapshots_retention
  ON calendar_external_snapshots (last_requested_at, id);

ALTER TABLE calendar_external_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_external_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON calendar_external_snapshots;
CREATE POLICY account_isolation ON calendar_external_snapshots
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_external_snapshots TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE calendar_external_snapshots_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0277_wiki_page_access
ALTER TABLE dev_wiki_pages ADD COLUMN IF NOT EXISTS access_mode text NOT NULL DEFAULT 'all';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dev_wiki_pages_access_mode_check') THEN
    ALTER TABLE dev_wiki_pages ADD CONSTRAINT dev_wiki_pages_access_mode_check
      CHECK (access_mode IN ('all', 'restricted'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_restricted
  ON dev_wiki_pages (account_id, id) WHERE access_mode = 'restricted';

CREATE TABLE IF NOT EXISTS dev_wiki_access (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  page_id     bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  user_id     bigint REFERENCES users(id) ON DELETE CASCADE,
  team_id     bigint REFERENCES teams(id) ON DELETE CASCADE,
  level       text NOT NULL CHECK (level IN ('view', 'edit')),
  granted_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dev_wiki_access_one_subject CHECK ((user_id IS NULL) <> (team_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_wiki_access_user
  ON dev_wiki_access (page_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_wiki_access_team
  ON dev_wiki_access (page_id, team_id) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dev_wiki_access_user ON dev_wiki_access (account_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dev_wiki_access_team ON dev_wiki_access (account_id, team_id) WHERE team_id IS NOT NULL;

ALTER TABLE dev_wiki_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_wiki_access FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON dev_wiki_access;
CREATE POLICY account_isolation ON dev_wiki_access
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_wiki_access TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE dev_wiki_access_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0278_wiki_page_comments
CREATE TABLE IF NOT EXISTS dev_wiki_comments (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  page_id     bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  author_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  edited_at   timestamptz
);

CREATE INDEX IF NOT EXISTS idx_dev_wiki_comments_page
  ON dev_wiki_comments (account_id, page_id, created_at, id);

ALTER TABLE dev_wiki_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_wiki_comments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON dev_wiki_comments;
CREATE POLICY account_isolation ON dev_wiki_comments
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_wiki_comments TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE dev_wiki_comments_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0279_mailbox_team_feed
ALTER TABLE email_imap_accounts ADD COLUMN IF NOT EXISTS team_feed BOOLEAN NOT NULL DEFAULT FALSE;

-- section: 0280_communication_links
CREATE TABLE IF NOT EXISTS communication_links (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source_kind text NOT NULL CHECK (source_kind IN ('email', 'action')),
  message_id  bigint REFERENCES email_messages(id) ON DELETE CASCADE,
  action_id   bigint REFERENCES record_actions(id) ON DELETE CASCADE,
  contact_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  record_id   bigint REFERENCES records(id) ON DELETE CASCADE,
  state       text NOT NULL CHECK (state IN ('linked', 'unclear')),
  rule        text NOT NULL CHECK (rule IN ('auto', 'thread', 'manual')),
  decided_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  decided_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((source_kind = 'email') = (message_id IS NOT NULL)),
  CHECK ((source_kind = 'action') = (action_id IS NOT NULL)),
  CHECK ((state = 'linked') = (record_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_communication_links_message ON communication_links (message_id) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_communication_links_action ON communication_links (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_communication_links_record ON communication_links (account_id, record_id) WHERE record_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS communication_link_history (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  link_id        bigint NOT NULL REFERENCES communication_links(id) ON DELETE CASCADE,
  from_record_id bigint REFERENCES records(id) ON DELETE SET NULL,
  to_record_id   bigint REFERENCES records(id) ON DELETE SET NULL,
  state          text NOT NULL,
  rule           text NOT NULL,
  decided_by     bigint REFERENCES users(id) ON DELETE SET NULL,
  decided_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_communication_link_history_link ON communication_link_history (link_id, id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['communication_links', 'communication_link_history'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY account_isolation ON %I
      USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
      WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)$p$, t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I TO avateam_app', t || '_id_seq');
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION communication_link_candidates(p_account bigint, p_contact bigint)
RETURNS SETOF bigint LANGUAGE sql STABLE AS $$
  SELECT DISTINCT r.id
    FROM records c
    JOIN records r ON r.account_id = c.account_id AND r.deleted_at IS NULL
     AND (r.contact_id = c.id OR r.counterparty_id = c.id
          OR (c.counterparty_id IS NOT NULL AND r.counterparty_id = c.counterparty_id))
    JOIN object_types ot ON ot.id = r.object_type_id AND ot.key IN ('contract', 'deal')
    LEFT JOIN statuses s ON s.id = r.status_id
   WHERE c.id = p_contact AND c.account_id = p_account AND c.deleted_at IS NULL
     AND COALESCE(s.active, true)
$$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT EXECUTE ON FUNCTION communication_link_candidates(bigint, bigint) TO avateam_app;
  END IF;
END $$;

WITH contact_choice AS (
  SELECT x.account_id, x.contact_id, k.n, k.only_id
    FROM (
      SELECT DISTINCT account_id, contact_id FROM email_messages WHERE contact_id IS NOT NULL
      UNION
      SELECT DISTINCT r.account_id, r.contact_id
        FROM record_actions a JOIN records r ON r.id = a.record_id
       WHERE r.contact_id IS NOT NULL AND a.channel IS NOT NULL AND a.type IN ('message', 'call')
    ) x
    CROSS JOIN LATERAL (
      SELECT count(*) AS n, min(id) AS only_id
        FROM communication_link_candidates(x.account_id, x.contact_id) AS id
    ) k
   WHERE k.n >= 1
), mail AS (
  INSERT INTO communication_links (account_id, source_kind, message_id, contact_id, record_id, state, rule)
  SELECT m.account_id, 'email', m.id, m.contact_id,
         CASE WHEN c.n = 1 THEN c.only_id END, CASE WHEN c.n = 1 THEN 'linked' ELSE 'unclear' END, 'auto'
    FROM email_messages m
    JOIN contact_choice c ON c.account_id = m.account_id AND c.contact_id = m.contact_id
   WHERE m.folder NOT IN ('drafts', 'trash', 'outbox', 'spam')
  ON CONFLICT DO NOTHING
  RETURNING 1
)
INSERT INTO communication_links (account_id, source_kind, action_id, contact_id, record_id, state, rule)
SELECT r.account_id, 'action', a.id, r.contact_id,
       CASE WHEN c.n = 1 THEN c.only_id END, CASE WHEN c.n = 1 THEN 'linked' ELSE 'unclear' END, 'auto'
  FROM record_actions a
  JOIN records r ON r.id = a.record_id
  JOIN contact_choice c ON c.account_id = r.account_id AND c.contact_id = r.contact_id
 WHERE a.channel IS NOT NULL AND a.type IN ('message', 'call')
ON CONFLICT DO NOTHING;

-- section: 0281_mail_next_steps
CREATE TABLE IF NOT EXISTS mail_next_steps (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  message_id bigint NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  record_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, record_id)
);
CREATE INDEX IF NOT EXISTS idx_mail_next_steps_record ON mail_next_steps (record_id);

ALTER TABLE mail_next_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_next_steps FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON mail_next_steps;
CREATE POLICY account_isolation ON mail_next_steps
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON mail_next_steps TO avateam_app;
  END IF;
END $$;

-- section: 0282_mail_thread_notes
CREATE TABLE IF NOT EXISTS mail_thread_notes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thread_key text NOT NULL CHECK (char_length(thread_key) BETWEEN 1 AND 1000),
  author_id  bigint REFERENCES users(id) ON DELETE SET NULL,
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mail_thread_notes_thread ON mail_thread_notes (account_id, thread_key, created_at, id);

ALTER TABLE mail_thread_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_thread_notes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON mail_thread_notes;
CREATE POLICY account_isolation ON mail_thread_notes
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON mail_thread_notes TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE mail_thread_notes_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0283_phone_call_recordings
CREATE TABLE IF NOT EXISTS phone_call_recordings (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id      bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  action_id       bigint NOT NULL REFERENCES record_actions(id) ON DELETE CASCADE,
  domain          text NOT NULL CHECK (char_length(domain) BETWEEN 1 AND 253),
  session_id      text NOT NULL CHECK (char_length(session_id) BETWEEN 1 AND 256),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'stored', 'failed')),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  last_error      text CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  storage_key     text,
  sha256          text,
  size_bytes      bigint,
  mime_type       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  stored_at       timestamptz,
  CONSTRAINT phone_call_recordings_session UNIQUE (account_id, domain, session_id),
  CONSTRAINT phone_call_recordings_file CHECK ((status = 'stored') = (storage_key IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_phone_call_recordings_due
  ON phone_call_recordings (next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_phone_call_recordings_action ON phone_call_recordings (action_id);
CREATE INDEX IF NOT EXISTS idx_phone_call_recordings_key
  ON phone_call_recordings (storage_key) WHERE storage_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS phone_call_origins (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id   bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  domain       text NOT NULL CHECK (char_length(domain) BETWEEN 1 AND 253),
  session_id   text CHECK (session_id IS NULL OR char_length(session_id) BETWEEN 1 AND 256),
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record_id    bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  extension    text NOT NULL CHECK (char_length(extension) BETWEEN 1 AND 100),
  phone_key    text NOT NULL CHECK (char_length(phone_key) BETWEEN 7 AND 15),
  created_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at   timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_phone_call_origins_session
  ON phone_call_origins (account_id, domain, session_id) WHERE session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_phone_call_origins_recent
  ON phone_call_origins (account_id, extension, phone_key, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['phone_call_recordings', 'phone_call_origins'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY account_isolation ON %I
      USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
      WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)$p$, t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I TO avateam_app', t || '_id_seq');
    END IF;
  END LOOP;
END $$;

-- section: 0284_outbound_calls_to_contact
DO $$
DECLARE
  moved_calls integer := 0;
  closed_tickets integer := 0;
BEGIN
  CREATE TEMP TABLE outbound_only_tickets ON COMMIT DROP AS
  SELECT t.id, t.contact_id
    FROM records t
    JOIN object_types tt ON tt.id = t.object_type_id AND tt.key = 'ticket'
    LEFT JOIN statuses s ON s.id = t.status_id
    JOIN records c ON c.id = t.contact_id AND c.account_id = t.account_id AND c.deleted_at IS NULL
    JOIN object_types ct ON ct.id = c.object_type_id AND ct.key = 'contact'
   WHERE t.deleted_at IS NULL
     AND t.title LIKE 'Исходящий звонок %'
     AND t.data->>'channelKey' = 'phone'
     AND t.author_id IS NULL AND t.taken_by IS NULL
     AND (t.status_id IS NULL OR s.key = 'new')
     AND NOT EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM records ch WHERE ch.parent_id = t.id AND ch.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM time_entries te WHERE te.record_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM record_attachments ra WHERE ra.record_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM record_pages rp WHERE rp.record_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM record_locations rloc WHERE rloc.record_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM record_links rl WHERE (rl.from_id = t.id OR rl.to_id = t.id) AND rl.kind <> 'followup')
     AND EXISTS (SELECT 1 FROM record_actions a WHERE a.record_id = t.id AND a.type = 'call')
     AND NOT EXISTS (
           SELECT 1 FROM record_actions a
            WHERE a.record_id = t.id
              AND NOT (a.type = 'call' AND a.channel = 'phone' AND a.direction = 'out' AND a.author_id IS NULL)
              AND NOT (a.type = 'system' AND a.author_id IS NULL));

  UPDATE record_actions a SET record_id = o.contact_id
    FROM outbound_only_tickets o
   WHERE a.record_id = o.id AND a.type = 'call';
  GET DIAGNOSTICS moved_calls = ROW_COUNT;

  INSERT INTO record_actions (record_id, type, text, payload)
  SELECT o.id, 'system', 'убрано в Корзину: исходящий звонок перенесён в ленту клиента (GitLab #297)',
         '{"kind":"trash","action":"deleted"}'::jsonb
    FROM outbound_only_tickets o;

  UPDATE records t SET deleted_at = now(), updated_at = now()
    FROM outbound_only_tickets o WHERE t.id = o.id;
  GET DIAGNOSTICS closed_tickets = ROW_COUNT;

  RAISE NOTICE '0284: звонков перенесено в ленту контакта — %, обращений убрано в Корзину — %', moved_calls, closed_tickets;
END $$;

-- section: 0284_record_actions_inbound_channel
CREATE INDEX IF NOT EXISTS idx_record_actions_inbound_channel
  ON record_actions (channel, created_at DESC)
  WHERE direction = 'in' AND channel IS NOT NULL;

-- section: 0285_helpdesk_close_mailings_as_spam
CREATE OR REPLACE FUNCTION records_unmark_spam_on_reopen() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM statuses s WHERE s.id = NEW.status_id AND s.active) THEN
    NEW.data := NEW.data - '_closedAsSpam';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS records_unmark_spam_on_reopen ON records;
CREATE TRIGGER records_unmark_spam_on_reopen
  BEFORE UPDATE OF status_id ON records
  FOR EACH ROW
  WHEN (NEW.status_id IS DISTINCT FROM OLD.status_id AND NEW.data ? '_closedAsSpam')
  EXECUTE FUNCTION records_unmark_spam_on_reopen();

-- section: 0286_mail_rules_actions
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS folder text;
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS mark_read boolean NOT NULL DEFAULT false;
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 100;
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS stop_processing boolean NOT NULL DEFAULT false;
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS imap_account_id bigint
  REFERENCES email_imap_accounts(id) ON DELETE CASCADE;
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE mail_rules DROP CONSTRAINT IF EXISTS mail_rules_match_type_check;
ALTER TABLE mail_rules ADD CONSTRAINT mail_rules_match_type_check
  CHECK (match_type IN ('from_email', 'from_domain', 'subject', 'to_email', 'list_id'));

ALTER TABLE mail_rules DROP CONSTRAINT IF EXISTS mail_rules_folder_check;
ALTER TABLE mail_rules ADD CONSTRAINT mail_rules_folder_check
  CHECK (folder IS NULL OR folder IN ('inbox', 'archive', 'spam', 'trash'));

ALTER TABLE mail_rules DROP CONSTRAINT IF EXISTS mail_rules_priority_check;
ALTER TABLE mail_rules ADD CONSTRAINT mail_rules_priority_check CHECK (priority BETWEEN 0 AND 10000);

ALTER TABLE mail_rules DROP CONSTRAINT IF EXISTS mail_rules_target_check;
ALTER TABLE mail_rules ADD CONSTRAINT mail_rules_target_check
  CHECK (NOT (category IS NOT NULL AND label_id IS NOT NULL)
         AND (category IS NOT NULL OR label_id IS NOT NULL OR folder IS NOT NULL OR mark_read));

ALTER TABLE mail_rules DROP CONSTRAINT IF EXISTS mail_rules_account_id_user_id_match_type_pattern_key;
CREATE UNIQUE INDEX IF NOT EXISTS mail_rules_condition_uq
  ON mail_rules (account_id, user_id, match_type, pattern, (COALESCE(imap_account_id, 0)));

ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS list_id text;

-- section: 0287_contract_register
CREATE TABLE IF NOT EXISTS contract_register (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,30}$'),
  year        INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2999),
  seq         INTEGER NOT NULL CHECK (seq > 0),
  number      TEXT NOT NULL CHECK (number <> ''),
  doc_date    DATE NOT NULL,
  record_id   BIGINT REFERENCES records(id) ON DELETE SET NULL,
  party_title TEXT,
  party_inn   TEXT,
  historical  BOOLEAN NOT NULL DEFAULT false,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT contract_register_number_uq UNIQUE (account_id, number),
  CONSTRAINT contract_register_seq_uq UNIQUE (account_id, kind, year, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS contract_register_record_uq ON contract_register (record_id) WHERE record_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS contract_register_list_idx ON contract_register (account_id, doc_date DESC, id DESC);

ALTER TABLE contract_register ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_register FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON contract_register;
CREATE POLICY account_isolation ON contract_register
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON contract_register TO avateam_app;
  END IF;
END $$;

ALTER TABLE document_templates ADD COLUMN IF NOT EXISTS system_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS document_templates_system_key_uq
  ON document_templates (account_id, system_key) WHERE system_key IS NOT NULL;

UPDATE fields f
   SET options = jsonb_set(f.options, '{values}', (f.options->'values') || to_jsonb('NDA'::text))
  FROM object_types ot
 WHERE ot.id = f.object_type_id AND ot.key = 'contract' AND f.key = 'kind'
   AND jsonb_typeof(f.options->'values') = 'array' AND NOT (f.options->'values') ? 'NDA';
UPDATE fields f
   SET options = jsonb_set(f.options, '{values}', (f.options->'values') || to_jsonb('Партнёрский договор'::text))
  FROM object_types ot
 WHERE ot.id = f.object_type_id AND ot.key = 'contract' AND f.key = 'kind'
   AND jsonb_typeof(f.options->'values') = 'array' AND NOT (f.options->'values') ? 'Партнёрский договор';

INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, 'ceo_post', 'Должность руководителя', 'string', '{}'::jsonb, 'Реквизиты',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + 1
  FROM object_types ot
 WHERE ot.key = 'counterparty'
ON CONFLICT (object_type_id, key) DO NOTHING;

-- section: 0288_contract_register_template_revision
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS template_id BIGINT REFERENCES document_templates(id) ON DELETE SET NULL;
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS template_version_id BIGINT REFERENCES document_template_versions(id) ON DELETE SET NULL;
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS template_version INTEGER CHECK (template_version IS NULL OR template_version > 0);
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS template_sha256 TEXT;
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS edition INTEGER CHECK (edition IS NULL OR edition > 0);
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS document_sha256 TEXT;
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS generated_at TIMESTAMPTZ;
ALTER TABLE contract_register ADD COLUMN IF NOT EXISTS template_history JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS contract_register_template_version_idx ON contract_register (template_version_id)
  WHERE template_version_id IS NOT NULL;

WITH gen AS (
  SELECT g.id AS reg_id, d.id AS doc_id, d.edition, d.template_id, d.template_version_id, v.version,
         v.sha256 AS template_sha, d.sha256 AS document_sha, d.created_at, d.created_by
    FROM contract_register g
    JOIN documents d ON d.record_id = g.record_id AND d.edition IS NOT NULL AND d.template_version_id IS NOT NULL
    JOIN document_templates t ON t.id = d.template_id AND t.system_key = g.kind
    JOIN document_template_versions v ON v.id = d.template_version_id
   WHERE g.record_id IS NOT NULL AND g.template_version_id IS NULL
), hist AS (
  SELECT reg_id, jsonb_agg(jsonb_build_object('edition', edition, 'templateId', template_id, 'versionId', template_version_id,
           'version', version, 'sha256', template_sha, 'documentSha256', document_sha, 'at', created_at, 'by', created_by)
         ORDER BY doc_id) AS history
    FROM gen GROUP BY reg_id
), last AS (
  SELECT DISTINCT ON (reg_id) * FROM gen ORDER BY reg_id, doc_id DESC
)
UPDATE contract_register g
   SET template_id = l.template_id, template_version_id = l.template_version_id, template_version = l.version,
       template_sha256 = l.template_sha, edition = l.edition, document_sha256 = l.document_sha, generated_at = l.created_at,
       template_history = h.history
  FROM last l JOIN hist h ON h.reg_id = l.reg_id
 WHERE g.id = l.reg_id;

-- section: 0290_email_list_unsubscribe
ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS list_unsubscribe text;
ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS list_unsubscribe_post text;

-- section: 0291_board_kind_milestones
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
     WHERE con.conrelid = 'boards'::regclass AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) LIKE '%kind%'
  LOOP
    EXECUTE format('ALTER TABLE boards DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE boards ADD CONSTRAINT boards_kind_check
  CHECK (kind IN ('standard', 'sprint', 'milestones'));

-- section: 0292_disable_jit_for_app_role
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    EXECUTE 'ALTER ROLE avateam_app SET jit = off';
  END IF;
END $$;

-- section: 0293_buttons_workflow_id
ALTER TABLE buttons
  ADD COLUMN IF NOT EXISTS workflow_id BIGINT REFERENCES workflows(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_buttons_workflow_id
  ON buttons(workflow_id)
  WHERE workflow_id IS NOT NULL;

-- section: 0294_record_links_duplicate
CREATE UNIQUE INDEX IF NOT EXISTS uq_record_links_duplicate_from
  ON record_links (from_id)
  WHERE kind = 'duplicate';

CREATE INDEX IF NOT EXISTS idx_record_links_duplicate_to
  ON record_links (to_id)
  WHERE kind = 'duplicate';

-- section: 0295_git_issue_links
CREATE TABLE IF NOT EXISTS git_issue_links (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id   bigint  NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  repo_path    text    NOT NULL CHECK (repo_path <> ''),
  issue_iid    integer NOT NULL CHECK (issue_iid > 0),
  issue_id     bigint,
  record_id    bigint  NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  web_url      text,
  source_tag   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE git_issue_links IS
  'Идемпотентная связка GitLab issue ↔ запись ERP (GitLab #313, #315).';

CREATE UNIQUE INDEX IF NOT EXISTS uq_git_issue_links_issue
  ON git_issue_links (account_id, repo_path, issue_iid);
CREATE INDEX IF NOT EXISTS idx_git_issue_links_record
  ON git_issue_links (account_id, record_id);
CREATE INDEX IF NOT EXISTS idx_git_issue_links_source_tag
  ON git_issue_links (account_id, source_tag)
  WHERE source_tag IS NOT NULL;

ALTER TABLE git_issue_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE git_issue_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON git_issue_links;
CREATE POLICY account_isolation ON git_issue_links
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON git_issue_links TO avateam_app;
  END IF;
END $$;

-- section: 0296_migrate_scenarios_to_workflows
WITH unmigrated AS (
  SELECT
    s.id,
    s.account_id,
    s.name,
    s.enabled,
    s.trigger,
    s.conditions,
    s.actions,
    ot.key AS object_type_key
  FROM scenarios s
  LEFT JOIN object_types ot ON ot.id = s.object_type_id
  WHERE NOT EXISTS (
    SELECT 1
      FROM workflows w
     WHERE w.account_id = s.account_id
       AND w.trigger->>'_migratedFromScenarioId' = s.id::text
  )
),
mapped AS (
  SELECT
    u.id AS scenario_id,
    u.account_id,
    u.name,
    u.enabled AS active,
    CASE u.trigger->>'event'
      WHEN 'record.created' THEN jsonb_strip_nulls(jsonb_build_object(
        'type', 'record_event',
        'event', 'created',
        'objectTypeKey', u.object_type_key,
        '_migratedFromScenarioId', u.id
      ))
      WHEN 'record.updated' THEN jsonb_strip_nulls(jsonb_build_object(
        'type', 'record_event',
        'event', 'updated',
        'objectTypeKey', u.object_type_key,
        '_migratedFromScenarioId', u.id
      ))
      WHEN 'record.status_changed' THEN jsonb_strip_nulls(jsonb_build_object(
        'type', 'record_event',
        'event', 'status_changed',
        'objectTypeKey', u.object_type_key,
        '_migratedFromScenarioId', u.id
      ))
      WHEN 'record.field_changed' THEN jsonb_strip_nulls(jsonb_build_object(
        'type', 'record_event',
        'event', 'field_changed',
        'objectTypeKey', u.object_type_key,
        '_migratedFromScenarioId', u.id
      ))
      WHEN 'message.received' THEN jsonb_strip_nulls(jsonb_build_object(
        'type', 'record_event',
        'event', 'message_received',
        'objectTypeKey', u.object_type_key,
        '_migratedFromScenarioId', u.id
      ))
      WHEN 'record.sla_breached' THEN jsonb_strip_nulls(jsonb_build_object(
        'type', 'record_event',
        'event', 'sla_breached',
        'objectTypeKey', u.object_type_key,
        '_migratedFromScenarioId', u.id
      ))
      ELSE jsonb_strip_nulls(jsonb_build_object(
        'type', 'manual',
        'objectTypeKey', u.object_type_key,
        '_migratedFromScenarioId', u.id
      ))
    END AS trigger,
    COALESCE(
      (
        SELECT jsonb_agg(step_src.mapped_step ORDER BY elem.ord)
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(u.actions) = 'array' THEN u.actions ELSE '[]'::jsonb END
          ) WITH ORDINALITY AS elem(a, ord)
          CROSS JOIN LATERAL (
            SELECT
              COALESCE(
                CASE WHEN jsonb_typeof(elem.a->'params') = 'object' THEN elem.a->'params' ELSE NULL END,
                elem.a
              ) AS p
          ) AS params_src
          CROSS JOIN LATERAL (
            SELECT CASE elem.a->>'op'
              WHEN 'add_comment' THEN jsonb_build_object(
                'id', 'migrated-' || elem.ord::text,
                'type', 'add_comment',
                'config', jsonb_build_object(
                  'text', COALESCE(params_src.p->>'text', '')
                )
              )
              WHEN 'set_status' THEN jsonb_build_object(
                'id', 'migrated-' || elem.ord::text,
                'type', 'set_status',
                'config', jsonb_build_object(
                  'statusKey', COALESCE(params_src.p->>'statusKey', '')
                )
              )
              WHEN 'set_field' THEN jsonb_build_object(
                'id', 'migrated-' || elem.ord::text,
                'type', 'set_field',
                'config', jsonb_build_object(
                  'fieldKey', COALESCE(params_src.p->>'field', params_src.p->>'fieldKey', ''),
                  'value', COALESCE(params_src.p->'value', 'null'::jsonb)
                )
              )
              WHEN 'create_subtask' THEN jsonb_build_object(
                'id', 'migrated-' || elem.ord::text,
                'type', 'create_record',
                'config', jsonb_build_object(
                  'objectTypeKey', COALESCE(params_src.p->>'objectTypeKey', ''),
                  'title', COALESCE(params_src.p->>'title', ''),
                  'parentFromTrigger', TRUE
                )
              )
              WHEN 'http_request' THEN jsonb_build_object(
                'id', 'migrated-' || elem.ord::text,
                'type', 'http_request',
                'config', jsonb_strip_nulls(jsonb_build_object(
                  'method', UPPER(COALESCE(NULLIF(BTRIM(params_src.p->>'method'), ''), 'POST')),
                  'url', COALESCE(params_src.p->>'url', ''),
                  'bodyTemplate', CASE
                    WHEN params_src.p->'body' IS NULL OR jsonb_typeof(params_src.p->'body') = 'null' THEN NULL
                    WHEN jsonb_typeof(params_src.p->'body') = 'string' THEN NULLIF(params_src.p->>'body', '')
                    ELSE (params_src.p->'body')::text
                  END
                ))
              )
              WHEN 'ai_draft_comment' THEN jsonb_build_object(
                'id', 'migrated-' || elem.ord::text,
                'type', 'ai_draft_comment',
                'config', jsonb_strip_nulls(jsonb_build_object(
                  'prompt', NULLIF(BTRIM(COALESCE(params_src.p->>'prompt', '')), '')
                ))
              )
              WHEN 'channel_reply' THEN jsonb_build_object(
                'id', 'migrated-' || elem.ord::text,
                'type', 'channel_reply',
                'config', CASE
                  WHEN NULLIF(BTRIM(COALESCE(params_src.p->>'text', '')), '') IS NOT NULL
                    THEN jsonb_build_object('text', params_src.p->>'text')
                  WHEN EXISTS (
                    SELECT 1
                      FROM jsonb_array_elements(u.actions) WITH ORDINALITY AS prev(pa, pord)
                     WHERE prev.pord < elem.ord
                       AND prev.pa->>'op' = 'ai_draft_comment'
                  )
                    THEN jsonb_build_object('useLastAiDraft', TRUE)
                  ELSE '{}'::jsonb
                END
              )
              ELSE NULL
            END AS mapped_step
          ) AS step_src
         WHERE step_src.mapped_step IS NOT NULL
      ),
      '[]'::jsonb
    ) AS raw_steps,
    u.conditions
  FROM unmigrated u
)
INSERT INTO workflows (account_id, name, trigger, steps, active)
SELECT
  m.account_id,
  m.name,
  m.trigger,
  CASE
    WHEN jsonb_typeof(m.conditions->'items') = 'array'
     AND jsonb_array_length(m.conditions->'items') > 0
    THEN jsonb_build_array(
      jsonb_build_object(
        'id', 'if-migrated',
        'type', 'if',
        'config', jsonb_build_object('conditions', m.conditions),
        'then', m.raw_steps
      )
    )
    ELSE m.raw_steps
  END AS steps,
  m.active
FROM mapped m
ORDER BY m.scenario_id;

UPDATE buttons b
   SET workflow_id = w.id
  FROM object_types ot
  JOIN workflows w
    ON w.account_id = ot.account_id
 WHERE b.object_type_id = ot.id
   AND b.scenario_id IS NOT NULL
   AND b.workflow_id IS NULL
   AND w.trigger->>'_migratedFromScenarioId' = b.scenario_id::text;

UPDATE scenarios s
   SET enabled = FALSE
 WHERE s.enabled = TRUE
   AND EXISTS (
     SELECT 1
       FROM workflows w
      WHERE w.account_id = s.account_id
        AND w.trigger->>'_migratedFromScenarioId' = s.id::text
   );

-- section: 0297_wiki_page_revisions
CREATE TABLE IF NOT EXISTS dev_wiki_revisions (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  page_id     BIGINT NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  content     TEXT NOT NULL DEFAULT '',
  blocks      JSONB NOT NULL DEFAULT '[]'::jsonb,
  edited_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_wiki_revisions IS
  'История версий страниц вики для просмотра и восстановления (GitLab #323).';

CREATE INDEX IF NOT EXISTS idx_dev_wiki_revisions_page
  ON dev_wiki_revisions (account_id, page_id, created_at DESC, id DESC);

ALTER TABLE dev_wiki_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_wiki_revisions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON dev_wiki_revisions;
CREATE POLICY account_isolation ON dev_wiki_revisions
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, DELETE ON dev_wiki_revisions TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE dev_wiki_revisions_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0298_call_recordings_retention
ALTER TABLE phone_call_recordings ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE phone_call_recordings
   SET expires_at = COALESCE(created_at, now()) + interval '180 days'
 WHERE expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_phone_call_recordings_expires
  ON phone_call_recordings (expires_at)
  WHERE expires_at IS NOT NULL AND storage_key IS NOT NULL;

-- section: 0299_board_estimate_scale
ALTER TABLE boards
  ADD COLUMN IF NOT EXISTS estimate_scale TEXT NOT NULL DEFAULT 'number'
  CHECK (estimate_scale IN ('number', 'fibonacci', 'tshirt'));

-- section: 0300_wiki_fts_and_links
CREATE OR REPLACE FUNCTION public.dev_wiki_blocks_plain_text(p_blocks jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT COALESCE(
    string_agg(
      regexp_replace(
        regexp_replace(COALESCE(elem->>'html', ''), '<[^>]+>', ' ', 'g'),
        '&nbsp;', ' ', 'gi'
      ),
      ' '
    ),
    ''
  )
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(p_blocks) = 'array' THEN p_blocks ELSE '[]'::jsonb END
  ) AS elem
  WHERE elem->>'type' = 'text'
$$;

COMMENT ON FUNCTION public.dev_wiki_blocks_plain_text(jsonb) IS
  'Извлечь чистый текст из текстовых блоков dev_wiki_pages.blocks для FTS и ts_headline (GitLab #307).';

ALTER TABLE dev_wiki_pages
  ADD COLUMN IF NOT EXISTS search_vector tsvector;

CREATE OR REPLACE FUNCTION public.dev_wiki_pages_search_vector_fn()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('russian', COALESCE(NEW.title, '')), 'A') ||
    setweight(to_tsvector('russian', public.dev_wiki_blocks_plain_text(NEW.blocks)), 'B');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS dev_wiki_pages_search_vector_trg ON dev_wiki_pages;
CREATE TRIGGER dev_wiki_pages_search_vector_trg
  BEFORE INSERT OR UPDATE OF title, blocks
  ON dev_wiki_pages
  FOR EACH ROW
  EXECUTE FUNCTION public.dev_wiki_pages_search_vector_fn();

UPDATE dev_wiki_pages
   SET search_vector =
     setweight(to_tsvector('russian', COALESCE(title, '')), 'A') ||
     setweight(to_tsvector('russian', public.dev_wiki_blocks_plain_text(blocks)), 'B')
 WHERE search_vector IS NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_pages_search_vector
  ON dev_wiki_pages USING GIN (search_vector);

COMMENT ON COLUMN dev_wiki_pages.search_vector IS
  'Полнотекстовый индекс статьи вики: title (вес A) + текст blocks (вес B), поддерживается триггером dev_wiki_pages_search_vector_trg.';

CREATE TABLE IF NOT EXISTS dev_wiki_links (
  id           BIGSERIAL PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  from_page_id BIGINT NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  to_page_id   BIGINT REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  to_record_id BIGINT REFERENCES records(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL DEFAULT 'mention' CHECK (kind IN ('wiki_link', 'mention', 'manual')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT dev_wiki_links_single_target_chk
    CHECK (((to_page_id IS NOT NULL)::int + (to_record_id IS NOT NULL)::int) = 1),
  CONSTRAINT dev_wiki_links_no_self_page_chk
    CHECK (to_page_id IS NULL OR to_page_id <> from_page_id)
);

COMMENT ON TABLE dev_wiki_links IS
  'Связи статей вики со страницами ([[links]], обратные ссылки) и записями системы (GitLab #306).';

CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_wiki_links_page
  ON dev_wiki_links (account_id, from_page_id, to_page_id, kind)
  WHERE to_page_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_wiki_links_record
  ON dev_wiki_links (account_id, from_page_id, to_record_id, kind)
  WHERE to_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_links_to_page
  ON dev_wiki_links (account_id, to_page_id)
  WHERE to_page_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_links_to_record
  ON dev_wiki_links (account_id, to_record_id)
  WHERE to_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_links_from_page
  ON dev_wiki_links (account_id, from_page_id);

ALTER TABLE dev_wiki_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_wiki_links FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_isolation ON dev_wiki_links;
CREATE POLICY account_isolation ON dev_wiki_links
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, DELETE ON dev_wiki_links TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE dev_wiki_links_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0301_board_stale_automation
ALTER TABLE boards
  ADD COLUMN IF NOT EXISTS auto_archive_days INT,
  ADD COLUMN IF NOT EXISTS auto_cancel_days INT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'boards_auto_archive_days_check'
  ) THEN
    ALTER TABLE boards
      ADD CONSTRAINT boards_auto_archive_days_check
      CHECK (auto_archive_days IS NULL OR auto_archive_days BETWEEN 1 AND 365);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'boards_auto_cancel_days_check'
  ) THEN
    ALTER TABLE boards
      ADD CONSTRAINT boards_auto_cancel_days_check
      CHECK (auto_cancel_days IS NULL OR auto_cancel_days BETWEEN 1 AND 365);
  END IF;
END $$;

-- section: 0302_board_saved_views
ALTER TABLE saved_views
  ADD COLUMN IF NOT EXISTS scope TEXT,
  ADD COLUMN IF NOT EXISTS is_shared BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_saved_views_board_scope
  ON saved_views (account_id, scope)
  WHERE scope IS NOT NULL;

-- section: 0303_record_assignees_order
ALTER TABLE record_assignees
  ADD COLUMN IF NOT EXISTS assigned_seq BIGINT GENERATED BY DEFAULT AS IDENTITY;

-- section: 0304_board_git_mr_rules
ALTER TABLE git_links
  ADD COLUMN IF NOT EXISTS resolving BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE boards
  ADD COLUMN IF NOT EXISTS git_mr_rules JSONB;

-- section: 0305_dev_intake_triage
CREATE TABLE IF NOT EXISTS dev_intake_state (
  record_id         BIGINT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id        BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  state             TEXT NOT NULL DEFAULT 'open'
                      CHECK (state IN ('open', 'snoozed', 'accepted', 'rejected', 'duplicate')),
  snoozed_until     TIMESTAMPTZ,
  wait_author_reply BOOLEAN NOT NULL DEFAULT FALSE,
  reject_reason     TEXT,
  resolution        TEXT
                      CHECK (resolution IS NULL OR resolution IN ('done', 'wont_do', 'duplicate', 'cannot_reproduce')),
  duplicate_of_id   BIGINT REFERENCES records(id) ON DELETE SET NULL,
  triaged_by        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  triaged_at        TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_intake_state IS
  'Состояние разбора входящей задачи разработки: активна, отложена, принята, отклонена или дубль (GitLab #354, #157).';

CREATE INDEX IF NOT EXISTS idx_dev_intake_state_lookup
  ON dev_intake_state (account_id, state, snoozed_until);

CREATE TABLE IF NOT EXISTS dev_intake_duty (
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id    BIGINT NOT NULL DEFAULT 0,
  user_ids      BIGINT[] NOT NULL DEFAULT '{}',
  cursor_index  INTEGER NOT NULL DEFAULT 0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, project_id)
);

COMMENT ON TABLE dev_intake_duty IS
  'Дежурные по входящим разработки (round-robin): project_id = 0 — общий список аккаунта (GitLab #354, #157).';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_intake_state', 'dev_intake_duty'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''app.current_account'', true)::bigint)
         WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0306_board_cascade_and_move_default
ALTER TABLE boards
  ADD COLUMN IF NOT EXISTS auto_close_parent BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS auto_close_children BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE boards
  ALTER COLUMN move_on_status SET DEFAULT TRUE;

-- section: 0307_bug_release_and_resolution
CREATE INDEX IF NOT EXISTS idx_records_data_resolution
  ON records (account_id, (data->>'resolution'))
  WHERE deleted_at IS NULL
    AND NULLIF(btrim(COALESCE(data->>'resolution', '')), '') IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_records_data_found_in_release
  ON records (account_id, (NULLIF(btrim(COALESCE(data->>'foundInRelease', '')), '')))
  WHERE deleted_at IS NULL
    AND NULLIF(btrim(COALESCE(data->>'foundInRelease', '')), '') IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_records_data_fixed_in_release
  ON records (account_id, (NULLIF(btrim(COALESCE(data->>'fixedInRelease', '')), '')))
  WHERE deleted_at IS NULL
    AND NULLIF(btrim(COALESCE(data->>'fixedInRelease', '')), '') IS NOT NULL;

-- section: 0308_task_severity_fields_and_prefix_migration
CREATE TABLE IF NOT EXISTS task_title_prefix_migrations (
  record_id      BIGINT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id     BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  old_title      TEXT NOT NULL,
  new_title      TEXT NOT NULL,
  old_data_patch JSONB NOT NULL,
  migrated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE task_title_prefix_migrations IS
  'Журнал обратимого переноса префиксов [P0]/[SECURITY]/[QA saastest] из заголовков задач в records.data (GitLab #331).';

CREATE INDEX IF NOT EXISTS idx_task_title_prefix_migrations_account
  ON task_title_prefix_migrations (account_id, migrated_at DESC);

DO $$
BEGIN
  ALTER TABLE task_title_prefix_migrations ENABLE ROW LEVEL SECURITY;
  ALTER TABLE task_title_prefix_migrations FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON task_title_prefix_migrations;
  CREATE POLICY account_isolation ON task_title_prefix_migrations
    USING (account_id = current_setting('app.current_account', true)::bigint)
    WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON task_title_prefix_migrations TO avateam_app;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_records_data_severity
  ON records (account_id, (data->>'severity'))
  WHERE deleted_at IS NULL
    AND NULLIF(btrim(COALESCE(data->>'severity', '')), '') IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_records_data_component
  ON records (account_id, (data->>'component'))
  WHERE deleted_at IS NULL
    AND NULLIF(btrim(COALESCE(data->>'component', '')), '') IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_records_data_environment
  ON records (account_id, (data->>'environment'))
  WHERE deleted_at IS NULL
    AND NULLIF(btrim(COALESCE(data->>'environment', '')), '') IS NOT NULL;

DO $$
DECLARE
  rec         RECORD;
  v_rest      TEXT;
  v_close_idx INT;
  v_inner     TEXT;
  v_tokens    TEXT[];
  v_tok       TEXT;
  v_key       TEXT;
  v_g_sev     TEXT;
  v_g_comp    TEXT;
  v_g_env     TEXT;
  v_unknown   TEXT[];
  v_sev       TEXT;
  v_comp      TEXT;
  v_env       TEXT;
  v_matched   BOOLEAN;
  v_stripped  TEXT;
  v_new_title TEXT;
  v_old_patch JSONB;
  v_new_patch JSONB;
  v_cur_data  JSONB;
BEGIN
  FOR rec IN
    SELECT r.id, r.account_id, r.title, COALESCE(r.data, '{}'::jsonb) AS data
      FROM records r
      JOIN object_types ot ON ot.id = r.object_type_id
     WHERE ot.key = 'task'
       AND r.deleted_at IS NULL
       AND ltrim(r.title) LIKE '[%]%'
       AND NOT EXISTS (
         SELECT 1 FROM task_title_prefix_migrations m WHERE m.record_id = r.id
       )
  LOOP
    v_rest := ltrim(rec.title);
    v_sev := NULL;
    v_comp := NULL;
    v_env := NULL;
    v_matched := FALSE;

    WHILE left(v_rest, 1) = '[' LOOP
      v_close_idx := strpos(v_rest, ']');
      EXIT WHEN v_close_idx <= 2;

      v_inner := btrim(substr(v_rest, 2, v_close_idx - 2));
      EXIT WHEN v_inner = '';

      v_tokens := regexp_split_to_array(v_inner, '[\s/,|:]+');
      v_g_sev := NULL;
      v_g_comp := NULL;
      v_g_env := NULL;
      v_unknown := ARRAY[]::TEXT[];

      FOREACH v_tok IN ARRAY v_tokens LOOP
        v_key := lower(btrim(v_tok));
        CONTINUE WHEN v_key = '';

        CASE v_key
          WHEN 'p0', 'crit', 'critical', 'blocker', 'sev0', 's0' THEN
            IF v_g_sev IS NULL THEN v_g_sev := 'P0'; END IF;
          WHEN 'p1', 'high', 'major', 'sev1', 's1' THEN
            IF v_g_sev IS NULL THEN v_g_sev := 'P1'; END IF;
          WHEN 'p2', 'med', 'medium', 'sev2', 's2' THEN
            IF v_g_sev IS NULL THEN v_g_sev := 'P2'; END IF;
          WHEN 'p3', 'low', 'minor', 'trivial', 'sev3', 's3' THEN
            IF v_g_sev IS NULL THEN v_g_sev := 'P3'; END IF;
          WHEN 'api', 'backend' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'api'; END IF;
          WHEN 'web', 'frontend', 'ui' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'web'; END IF;
          WHEN 'db', 'postgres', 'sql' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'db'; END IF;
          WHEN 'git', 'gitlab' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'git'; END IF;
          WHEN 'mail' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'mail'; END IF;
          WHEN 'calendar' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'calendar'; END IF;
          WHEN 'helpdesk' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'helpdesk'; END IF;
          WHEN 'crm' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'crm'; END IF;
          WHEN 'wiki' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'wiki'; END IF;
          WHEN 'mcp' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'mcp'; END IF;
          WHEN 'infra', 'devops' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'infra'; END IF;
          WHEN 'security', 'sec' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'security'; END IF;
          WHEN 'qa' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'qa'; END IF;
          WHEN 'other' THEN
            IF v_g_comp IS NULL THEN v_g_comp := 'other'; END IF;
          WHEN 'prod', 'production' THEN
            IF v_g_env IS NULL THEN v_g_env := 'prod'; END IF;
          WHEN 'staging', 'stage' THEN
            IF v_g_env IS NULL THEN v_g_env := 'staging'; END IF;
          WHEN 'dev', 'development' THEN
            IF v_g_env IS NULL THEN v_g_env := 'dev'; END IF;
          WHEN 'local', 'localhost' THEN
            IF v_g_env IS NULL THEN v_g_env := 'local'; END IF;
          WHEN 'saastest', 'test', 'sandbox' THEN
            IF v_g_env IS NULL THEN v_g_env := v_key; END IF;
          ELSE
            v_unknown := array_append(v_unknown, v_tok);
        END CASE;
      END LOOP;

      IF v_g_comp IS NOT NULL
         AND v_g_env IS NULL
         AND array_length(v_unknown, 1) = 1
         AND v_unknown[1] ~* '^[a-z0-9][a-z0-9._-]{1,31}$'
      THEN
        v_g_env := lower(v_unknown[1]);
        v_unknown := ARRAY[]::TEXT[];
      END IF;

      EXIT WHEN (v_g_sev IS NULL AND v_g_comp IS NULL AND v_g_env IS NULL)
             OR COALESCE(array_length(v_unknown, 1), 0) > 0;

      v_matched := TRUE;
      IF v_g_sev IS NOT NULL AND v_sev IS NULL THEN v_sev := v_g_sev; END IF;
      IF v_g_comp IS NOT NULL AND v_comp IS NULL THEN v_comp := v_g_comp; END IF;
      IF v_g_env IS NOT NULL AND v_env IS NULL THEN v_env := v_g_env; END IF;

      v_rest := ltrim(substr(v_rest, v_close_idx + 1));
    END LOOP;

    CONTINUE WHEN NOT v_matched;

    v_stripped := btrim(regexp_replace(v_rest, '^[:—–-]\s+', ''));
    IF v_stripped <> '' THEN
      v_new_title := v_stripped;
    ELSE
      v_new_title := rec.title;
    END IF;

    v_cur_data := rec.data;
    v_old_patch := '{}'::jsonb;
    v_new_patch := '{}'::jsonb;

    IF v_sev IS NOT NULL AND NULLIF(btrim(COALESCE(v_cur_data->>'severity', '')), '') IS NULL THEN
      v_old_patch := v_old_patch || jsonb_build_object('severity', v_cur_data->'severity');
      v_new_patch := v_new_patch || jsonb_build_object('severity', to_jsonb(v_sev));
    END IF;

    IF v_comp IS NOT NULL AND NULLIF(btrim(COALESCE(v_cur_data->>'component', '')), '') IS NULL THEN
      v_old_patch := v_old_patch || jsonb_build_object('component', v_cur_data->'component');
      v_new_patch := v_new_patch || jsonb_build_object('component', to_jsonb(v_comp));
    END IF;

    IF v_env IS NOT NULL AND NULLIF(btrim(COALESCE(v_cur_data->>'environment', '')), '') IS NULL THEN
      v_old_patch := v_old_patch || jsonb_build_object('environment', v_cur_data->'environment');
      v_new_patch := v_new_patch || jsonb_build_object('environment', to_jsonb(v_env));
    END IF;

    CONTINUE WHEN v_new_title = rec.title AND v_new_patch = '{}'::jsonb;

    INSERT INTO task_title_prefix_migrations (record_id, account_id, old_title, new_title, old_data_patch)
    VALUES (rec.id, rec.account_id, rec.title, v_new_title, v_old_patch)
    ON CONFLICT (record_id) DO NOTHING;

    IF FOUND THEN
      UPDATE records
         SET title = v_new_title,
             data = COALESCE(data, '{}'::jsonb) || v_new_patch
       WHERE id = rec.id;
    END IF;
  END LOOP;
END $$;

-- section: 0309_dev_severity_sla
CREATE TABLE IF NOT EXISTS dev_severity_sla_notices (
  record_id            BIGINT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id           BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deadline_at          TIMESTAMPTZ NOT NULL,
  reminder_24h_sent_at TIMESTAMPTZ,
  breach_notified_at   TIMESTAMPTZ,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_severity_sla_notices IS
  'Отметки отправленных предупреждений (за 24 ч) и просрочек SLA по серьёзности задачи P0/P1 (GitLab #333).';

CREATE INDEX IF NOT EXISTS idx_dev_severity_sla_notices_deadline
  ON dev_severity_sla_notices (account_id, deadline_at);

ALTER TABLE dev_severity_sla_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_severity_sla_notices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON dev_severity_sla_notices;
CREATE POLICY account_isolation ON dev_severity_sla_notices
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_severity_sla_notices TO avateam_app;
  END IF;
END $$;

-- section: 0310_dev_user_capacity
CREATE TABLE IF NOT EXISTS dev_user_capacity (
  account_id          BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id             BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode                TEXT NOT NULL DEFAULT 'tasks' CHECK (mode IN ('hours', 'tasks')),
  weekly_hours        NUMERIC(6,2) NOT NULL DEFAULT 40 CHECK (weekly_hours >= 0 AND weekly_hours <= 168),
  weekly_tasks        NUMERIC(6,2) NOT NULL DEFAULT 8 CHECK (weekly_tasks >= 0 AND weekly_tasks <= 500),
  vacation_from       DATE,
  vacation_to         DATE,
  duty_hours_per_week NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (duty_hours_per_week >= 0 AND duty_hours_per_week <= 168),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id),
  CONSTRAINT dev_user_capacity_vacation_range_chk CHECK (
    vacation_from IS NULL OR vacation_to IS NULL OR vacation_from <= vacation_to
  )
);

COMMENT ON TABLE dev_user_capacity IS
  'Недельная ёмкость исполнителя в разработке: режим (часы/задачи), отпуск и дежурства (GitLab #343, #344).';

ALTER TABLE dev_user_capacity ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_user_capacity FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON dev_user_capacity;
CREATE POLICY account_isolation ON dev_user_capacity
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_user_capacity TO avateam_app;
  END IF;
END $$;

-- section: 0311_dev_project_updates_history
CREATE TABLE IF NOT EXISTS dev_project_updates (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id  BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  author_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  health      TEXT NOT NULL CHECK (health IN ('on_track', 'at_risk', 'off_track')),
  summary     TEXT NOT NULL,
  metrics     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_project_updates IS
  'Апдейты здоровья проекта («в графике / под риском / отстаёт») с авто-снимком метрик на момент публикации (GitLab #160).';

CREATE INDEX IF NOT EXISTS idx_dev_project_updates_project_created
  ON dev_project_updates (account_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dev_project_history (
  id          BIGSERIAL PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id  BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  actor_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL CHECK (kind IN (
                'due_shift',
                'start_shift',
                'owner_change',
                'milestone_shift',
                'scope_change',
                'update',
                'snapshot'
              )),
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_project_history IS
  'Лента проектной истории: переносы сроков, сдвиги вех/спринтов, смена владельца, изменения состава, апдейты и снимки плана (GitLab #345).';

CREATE INDEX IF NOT EXISTS idx_dev_project_history_project_created
  ON dev_project_history (account_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dev_project_snapshots (
  id               BIGSERIAL PRIMARY KEY,
  account_id       BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id       BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  author_id        BIGINT REFERENCES users(id) ON DELETE SET NULL,
  label            TEXT NOT NULL,
  planned_start_at TIMESTAMPTZ,
  planned_due_at   TIMESTAMPTZ,
  owner_id         BIGINT REFERENCES users(id) ON DELETE SET NULL,
  owner_name       TEXT,
  milestones       JSONB NOT NULL DEFAULT '[]'::jsonb,
  task_ids         JSONB NOT NULL DEFAULT '[]'::jsonb,
  task_count       INT NOT NULL DEFAULT 0,
  done_count       INT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_project_snapshots IS
  'Снимки плана проекта (сроки, владелец, вехи/спринты, состав задач) для сравнения «план тогда / план сейчас» (GitLab #345).';

CREATE INDEX IF NOT EXISTS idx_dev_project_snapshots_project_created
  ON dev_project_snapshots (account_id, project_id, created_at DESC);

DO $$
DECLARE
  t text;
  seq text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_project_updates', 'dev_project_history', 'dev_project_snapshots'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      seq := t || '_id_seq';
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I TO avateam_app', seq);
    END IF;
  END LOOP;
END $$;

-- section: 0312_dev_board_sprints
CREATE TABLE IF NOT EXISTS dev_board_sprints (
  id            BIGSERIAL PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  board_id      BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  goal          TEXT NOT NULL DEFAULT '',
  starts_on     DATE,
  ends_on       DATE,
  state         TEXT NOT NULL DEFAULT 'planned'
                  CHECK (state IN ('planned', 'active', 'closed')),
  started_at    TIMESTAMPTZ,
  closed_at     TIMESTAMPTZ,
  goal_achieved BOOLEAN,
  retrospective TEXT NOT NULL DEFAULT '',
  summary       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_board_sprints IS
  'Спринты внутри постоянной доски разработки: планируемые, активный и завершённые со снимком итога (GitLab #150).';

CREATE INDEX IF NOT EXISTS idx_dev_board_sprints_board_state
  ON dev_board_sprints (account_id, board_id, state);

CREATE UNIQUE INDEX IF NOT EXISTS dev_board_sprints_one_active_idx
  ON dev_board_sprints (board_id)
  WHERE state = 'active';

CREATE TABLE IF NOT EXISTS dev_sprint_records (
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sprint_id  BIGINT NOT NULL REFERENCES dev_board_sprints(id) ON DELETE CASCADE,
  record_id  BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  added_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (sprint_id, record_id)
);

COMMENT ON TABLE dev_sprint_records IS
  'Привязка задач к спринтам внутри постоянной доски с сохранением исторического состава закрытых спринтов (GitLab #150).';

CREATE INDEX IF NOT EXISTS idx_dev_sprint_records_account_record
  ON dev_sprint_records (account_id, record_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_board_sprints', 'dev_sprint_records'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT USAGE, SELECT ON SEQUENCE dev_board_sprints_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0313_task_severity_choices
UPDATE fields f
   SET options = jsonb_set(f.options, '{values}', (f.options->'values') || (
     SELECT jsonb_agg(code ORDER BY code)
       FROM unnest(ARRAY['P0', 'P1', 'P2', 'P3']) AS codes(code)
      WHERE NOT ((f.options->'values') ? code)
   ))
  FROM object_types ot
 WHERE ot.id = f.object_type_id AND ot.key = 'task'
   AND f.key = 'severity' AND f.type = 'list'
   AND f.options->>'_hiddenBy' = '0186_task_priority_duplicates'
   AND f.options->>'hidden' = 'true'
   AND jsonb_typeof(f.options->'values') = 'array'
   AND f.options->'values' <> '[]'::jsonb
   AND NOT ((f.options->'values') ?& ARRAY['P0', 'P1', 'P2', 'P3']);

-- section: 0314_dev_goals
INSERT INTO object_types (account_id, key, name, base, position)
SELECT id, 'goal', 'Цель', 'project', 140 FROM accounts
ON CONFLICT (account_id, key) DO NOTHING;

CREATE TABLE IF NOT EXISTS dev_goals (
  record_id bigint PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_id bigint NOT NULL REFERENCES users(id),
  quarter text NOT NULL CHECK (quarter ~ '^[1-9][0-9]{3}-Q[1-4]$'),
  state text NOT NULL CHECK (state IN ('planned','active','achieved','cancelled')),
  health text CHECK (health IN ('on_track','at_risk','off_track')),
  revision integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, record_id)
);
CREATE INDEX IF NOT EXISTS dev_goals_quarter ON dev_goals(account_id, quarter);

CREATE TABLE IF NOT EXISTS dev_goal_projects (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  goal_id bigint NOT NULL,
  project_id bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  PRIMARY KEY (goal_id, project_id),
  FOREIGN KEY (account_id, goal_id) REFERENCES dev_goals(account_id, record_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS dev_goal_projects_project ON dev_goal_projects(account_id, project_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_goals', 'dev_goal_projects'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0315_task_template_projects
ALTER TABLE task_templates
  ADD COLUMN IF NOT EXISTS project_id bigint REFERENCES records(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS task_templates_account_project
  ON task_templates(account_id, project_id, id);

-- section: 0316_record_attachment_versions
CREATE UNIQUE INDEX IF NOT EXISTS record_attachments_account_id_id ON record_attachments(account_id, id);

CREATE TABLE IF NOT EXISTS record_attachment_versions (
  account_id bigint NOT NULL,
  attachment_id bigint NOT NULL,
  version_no integer NOT NULL CHECK (version_no >= 2),
  filename text NOT NULL,
  mime_type text,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  storage_key text NOT NULL,
  sha256 text NOT NULL,
  uploaded_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, attachment_id, version_no),
  FOREIGN KEY (account_id, attachment_id) REFERENCES record_attachments(account_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS record_attachment_versions_storage_key ON record_attachment_versions(storage_key);
ALTER TABLE record_attachment_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE record_attachment_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON record_attachment_versions;
CREATE POLICY account_isolation ON record_attachment_versions
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE (filename) ON record_attachment_versions TO avateam_app;
  END IF;
END $$;

-- section: 0317_notification_channels
ALTER TABLE notification_prefs
  ADD COLUMN IF NOT EXISTS email_verified_address text,
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_code_hash text,
  ADD COLUMN IF NOT EXISTS email_code_address text,
  ADD COLUMN IF NOT EXISTS email_code_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_code_attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_retry_at timestamptz;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS email_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS browser boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_notifications_email_pending
  ON notifications (account_id, user_id, id) WHERE email_pending;
CREATE INDEX IF NOT EXISTS idx_notifications_browser
  ON notifications (user_id, id DESC) WHERE browser AND read_at IS NULL;

-- section: 0318_contract_project_statuses
DO $$
DECLARE
  ot record;
  sid bigint;
BEGIN
  FOR ot IN SELECT id, account_id, key, status_set_id FROM object_types WHERE key IN ('contract', 'project')
  LOOP
    sid := ot.status_set_id;
    IF sid IS NULL THEN
      IF ot.key <> 'project' THEN CONTINUE; END IF;
      INSERT INTO status_sets (account_id, name) VALUES (ot.account_id, 'Статусы проекта') RETURNING id INTO sid;
      UPDATE object_types SET status_set_id = sid WHERE id = ot.id;
    ELSIF NOT EXISTS (SELECT 1 FROM status_sets WHERE id = sid AND account_id = ot.account_id)
       OR EXISTS (SELECT 1 FROM object_types WHERE status_set_id = sid AND id <> ot.id)
       OR EXISTS (SELECT 1 FROM status_transitions WHERE status_set_id = sid) THEN
      CONTINUE;
    END IF;

    IF ot.key = 'contract' THEN
      IF EXISTS (SELECT 1 FROM statuses WHERE status_set_id = sid AND key = 'creating' AND is_initial AND NOT archived)
         AND EXISTS (SELECT 1 FROM statuses WHERE status_set_id = sid AND key = 'draft' AND name = 'Черновик' AND NOT archived AND NOT active)
         AND NOT EXISTS (SELECT 1 FROM statuses WHERE status_set_id = sid AND is_initial AND key <> 'creating') THEN
        WITH ordered AS (
          SELECT id, (row_number() OVER (ORDER BY (key = 'draft') DESC, position, id) - 1)::int AS pos
          FROM statuses WHERE status_set_id = sid
        )
        UPDATE statuses s SET position = o.pos, is_initial = (s.key = 'draft'),
                              active = (s.key = 'draft' OR s.active)
        FROM ordered o WHERE o.id = s.id;
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM statuses WHERE status_set_id = sid AND key NOT IN ('active','paused','done','archived'))
       AND NOT EXISTS (SELECT 1 FROM statuses WHERE status_set_id = sid AND is_initial AND key <> 'active') THEN
      INSERT INTO statuses (status_set_id, key, name, color, active, is_initial, position) VALUES
        (sid, 'active', 'Активен', '#3d85c6', true, true, 1),
        (sid, 'paused', 'На паузе', '#f0ad4e', true, false, 2),
        (sid, 'done', 'Завершён', '#5a9e4f', false, false, 3),
        (sid, 'archived', 'Архив', '#777777', false, false, 4)
      ON CONFLICT (status_set_id, key) DO NOTHING;
      UPDATE statuses SET name = 'На паузе'
        WHERE status_set_id = sid AND key = 'paused' AND name = 'Приостановлен' AND NOT archived;
    END IF;
  END LOOP;
END $$;

-- section: 0319_deal_outcome
UPDATE fields f
   SET options = f.options || jsonb_build_object(
     'retired', true, 'hidden', true, '_hiddenBy', '0319_deal_outcome', '_before0319', f.options
   )
  FROM object_types ot
 WHERE ot.id = f.object_type_id AND ot.account_id = f.account_id AND ot.key = 'deal'
   AND f.key = 'closed_result' AND f.type = 'list' AND f.name = 'Сделка завершена'
   AND jsonb_typeof(f.options) = 'object'
   AND f.options->'values' = '["Не завершена","Успешно","Неуспешно"]'::jsonb
   AND f.options->>'retired' IS DISTINCT FROM 'true'
   AND f.options->>'required' IS DISTINCT FROM 'true'
   AND NOT (f.options ? '_before0319')
   AND NOT EXISTS (SELECT 1 FROM saved_views v WHERE v.object_type_id = ot.id
                    AND strpos(to_jsonb(v)::text, 'closed_result') > 0)
   AND NOT EXISTS (SELECT 1 FROM reports t WHERE t.account_id = ot.account_id
                    AND strpos(t.config::text, 'closed_result') > 0)
   AND NOT EXISTS (SELECT 1 FROM workflows w WHERE w.account_id = ot.account_id
                    AND strpos(to_jsonb(w)::text, 'closed_result') > 0)
   AND NOT EXISTS (SELECT 1 FROM scenarios sc WHERE sc.account_id = ot.account_id
                    AND (sc.object_type_id IS NULL OR sc.object_type_id = ot.id)
                    AND strpos(to_jsonb(sc)::text, 'closed_result') > 0)
   AND NOT EXISTS (SELECT 1 FROM buttons b WHERE b.object_type_id = ot.id
                    AND strpos(b.show_conditions::text, 'closed_result') > 0)
   AND NOT EXISTS (SELECT 1 FROM report_metrics m WHERE m.account_id = ot.account_id
                    AND (m.object_type_key IS NULL OR m.object_type_key = ot.key)
                    AND strpos(m.config::text, 'closed_result') > 0)
   AND NOT EXISTS (SELECT 1 FROM document_templates d WHERE d.account_id = ot.account_id
                    AND (d.object_type_id IS NULL OR d.object_type_id = ot.id)
                    AND strpos(d.body, 'closed_result') > 0)
   AND NOT EXISTS (SELECT 1 FROM fields dep WHERE dep.account_id = ot.account_id
                    AND strpos(dep.options::text, 'closed_result') > 0);

-- section: 0320_meeting_crm_details
ALTER TABLE calendar_events
  ADD COLUMN IF NOT EXISTS meeting_agenda text,
  ADD COLUMN IF NOT EXISTS reminder_minutes smallint CHECK (reminder_minutes BETWEEN 1 AND 10080),
  ADD COLUMN IF NOT EXISTS reminded_start_at timestamptz,
  ADD COLUMN IF NOT EXISTS meeting_result_hash text;
CREATE INDEX IF NOT EXISTS meeting_reminders_due ON calendar_events(start_at)
  WHERE calendar_account_id IS NULL AND reminder_minutes IS NOT NULL AND NOT all_day
    AND reminded_start_at IS DISTINCT FROM start_at;

CREATE TABLE IF NOT EXISTS crm_meeting_contacts (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  meeting_id bigint NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  contact_id bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  response text NOT NULL CHECK(response IN ('pending','accepted','declined','tentative')),
  PRIMARY KEY(account_id, meeting_id, contact_id)
);
CREATE INDEX IF NOT EXISTS crm_meeting_contacts_contact_idx ON crm_meeting_contacts(contact_id);
CREATE INDEX IF NOT EXISTS crm_meeting_contacts_meeting_idx ON crm_meeting_contacts(meeting_id);
ALTER TABLE crm_meeting_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_meeting_contacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON crm_meeting_contacts;
CREATE POLICY account_isolation ON crm_meeting_contacts
  USING (account_id=current_setting('app.current_account',true)::bigint)
  WITH CHECK (account_id=current_setting('app.current_account',true)::bigint);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='avateam_app') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON crm_meeting_contacts TO avateam_app;
  END IF;
END $$;

INSERT INTO fields(account_id,object_type_id,key,name,type,options,set_name,position)
SELECT ot.account_id,ot.id,'next_contact_date','Дата следующего касания','date',
  '{"meetingNextContact":true}'::jsonb,'CRM',COALESCE((SELECT max(position) FROM fields WHERE object_type_id=ot.id),0)+1
FROM object_types ot WHERE ot.key='deal'
ON CONFLICT(object_type_id,key) DO NOTHING;

-- section: 0321_outbox_worker_health
CREATE TABLE runtime_outbox_heartbeat (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  started_at timestamptz NOT NULL,
  last_tick_at timestamptz NOT NULL,
  last_tick_ok boolean NOT NULL,
  ticks_total bigint NOT NULL CHECK (ticks_total > 0)
);
REVOKE ALL ON runtime_outbox_heartbeat FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    REVOKE ALL ON runtime_outbox_heartbeat FROM avateam_app;
    GRANT SELECT ON runtime_outbox_heartbeat TO avateam_app;
  END IF;
END $$;

-- section: 0322_automation_delivery
ALTER TABLE workflow_runs ADD COLUMN domain_event_id BIGINT;
CREATE UNIQUE INDEX workflow_runs_domain_event_once
  ON workflow_runs (account_id, workflow_id, domain_event_id)
  WHERE domain_event_id IS NOT NULL;

ALTER TABLE planners
  ADD COLUMN retry_at TIMESTAMPTZ,
  ADD COLUMN last_failed_at TIMESTAMPTZ,
  ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;

-- section: 0323_email_conversion_request
CREATE TABLE IF NOT EXISTS email_conversion_requests (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{8,128}$'),
  message_id bigint NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id, request_key)
);
CREATE INDEX IF NOT EXISTS email_conversion_requests_message_idx ON email_conversion_requests(message_id);
CREATE INDEX IF NOT EXISTS email_conversion_requests_user_idx ON email_conversion_requests(user_id);
ALTER TABLE email_conversion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_conversion_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON email_conversion_requests;
CREATE POLICY account_isolation ON email_conversion_requests
  USING (account_id=current_setting('app.current_account',true)::bigint)
  WITH CHECK (account_id=current_setting('app.current_account',true)::bigint);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='avateam_app') THEN
    REVOKE ALL ON email_conversion_requests FROM avateam_app;
    GRANT SELECT, INSERT, UPDATE (result) ON email_conversion_requests TO avateam_app;
  END IF;
END $$;

-- section: 0323_project_code
CREATE TABLE IF NOT EXISTS project_code (
  project_id    bigint PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  is_product    boolean NOT NULL DEFAULT false,
  code_mode     text CHECK (code_mode IN ('gitlab', 'external', 'none')),
  external_url  text NOT NULL DEFAULT ''
                  CHECK (external_url = '' OR external_url ~ '^https?://[^/@[:space:]]+(/[^[:space:]]*)?$'),
  updated_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE project_code IS
  'Продукт и код проекта: признак «Продукт», где код (gitlab/external/none) и внешняя ссылка (GitLab #358)';

CREATE INDEX IF NOT EXISTS idx_project_code_account ON project_code (account_id) WHERE is_product;

CREATE TABLE IF NOT EXISTS project_repos (
  project_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  repo_id     bigint NOT NULL REFERENCES git_repos(id) ON DELETE CASCADE,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, repo_id)
);

COMMENT ON TABLE project_repos IS
  'Репозитории аккаунта, явно отнесённые к проекту (GitLab #358)';

CREATE INDEX IF NOT EXISTS idx_project_repos_repo ON project_repos (repo_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_code', 'project_repos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''app.current_account'', true)::bigint)
         WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0324_fin_control_reviews
CREATE TABLE IF NOT EXISTS fin_control_reviews (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  period_month text NOT NULL CHECK (period_month ~ '^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$'),
  finding_id text NOT NULL CHECK (finding_id ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('open','in_progress','done')),
  comment_text text NOT NULL DEFAULT '' CHECK (length(comment_text) <= 1000),
  task_id bigint REFERENCES records(id) ON DELETE SET NULL,
  updated_by bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (account_id, period_month, finding_id)
);

CREATE INDEX IF NOT EXISTS fin_control_reviews_task ON fin_control_reviews(task_id) WHERE task_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS fin_payroll_types (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type_code text NOT NULL CHECK (type_code ~ '^[0-9a-f]{12}$'),
  classification text NOT NULL CHECK (classification IN ('bonus','other')),
  updated_by bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, type_code)
);

ALTER TABLE fin_payroll_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE fin_payroll_types FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON fin_payroll_types;
CREATE POLICY account_isolation ON fin_payroll_types
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

ALTER TABLE fin_control_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE fin_control_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON fin_control_reviews;
CREATE POLICY account_isolation ON fin_control_reviews
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE ON fin_control_reviews TO avateam_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON fin_payroll_types TO avateam_app;
  END IF;
END $$;

-- section: 0324_project_kind
ALTER TABLE project_code
  ADD COLUMN IF NOT EXISTS project_kind text CHECK (project_kind IN ('internal', 'external'));

COMMENT ON COLUMN project_code.project_kind IS
  'Тип проекта: internal — для себя, external — для заказчика; NULL — не указано (GitLab #372)';

UPDATE project_code SET project_kind = 'internal' WHERE is_product AND project_kind IS NULL;

CREATE INDEX IF NOT EXISTS idx_project_code_kind ON project_code (account_id, project_kind) WHERE project_kind IS NOT NULL;

-- section: 0325_finance_plan_control
CREATE TABLE IF NOT EXISTS fin_plan_events (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('money', 'bdr')),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  version integer NOT NULL CHECK (version > 0),
  revision integer NOT NULL CHECK (revision > 0),
  state text NOT NULL CHECK (state IN ('draft','submitted','approved','closed','reopening')),
  action text NOT NULL CHECK (action IN ('submit','approve','return','revise','close','requestReopen','reopen','denyReopen')),
  actor_id bigint NOT NULL,
  reason text NOT NULL CHECK (length(reason) <= 500 AND (action IN ('approve','submit') OR length(btrim(reason)) > 0)),
  token text NOT NULL CHECK (length(token) = 64),
  snapshot jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (account_id, kind, year, month, version),
  CHECK ((action = 'submit') = (snapshot IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS fin_plan_authors (
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('money', 'bdr')),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  revision integer NOT NULL CHECK (revision > 0),
  user_id bigint NOT NULL,
  PRIMARY KEY (account_id, kind, year, month, revision, user_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fin_plan_events','fin_plan_authors'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format('CREATE POLICY account_isolation ON %I
      USING (account_id = current_setting(''app.current_account'', true)::bigint)
      WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('REVOKE ALL ON %I FROM avateam_app', t);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0325_project_task_key
ALTER TABLE project_code
  ADD COLUMN IF NOT EXISTS task_key text CHECK (task_key ~ '^[A-Z][A-Z0-9]{1,5}$');

COMMENT ON COLUMN project_code.task_key IS
  'Ключ задач проекта: KZ-<номер записи>; NULL — общий AVA-<номер> (GitLab #372)';

CREATE TABLE IF NOT EXISTS project_task_keys (
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key         text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,5}$'),
  project_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, key)
);

COMMENT ON TABLE project_task_keys IS
  'Все ключи задач, выданные проектам: действующие и прежние (GitLab #372)';

CREATE INDEX IF NOT EXISTS idx_project_task_keys_project ON project_task_keys (project_id);

ALTER TABLE project_task_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_task_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON project_task_keys;
CREATE POLICY account_isolation ON project_task_keys
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON project_task_keys TO avateam_app;
  END IF;
END $$;

-- section: 0326_project_parent
ALTER TABLE project_code
  ADD COLUMN IF NOT EXISTS parent_project_id bigint REFERENCES records(id) ON DELETE SET NULL
    CHECK (parent_project_id IS NULL OR parent_project_id <> project_id);

COMMENT ON COLUMN project_code.parent_project_id IS
  'Родительский проект: продукт, в который входит этот проект; NULL — верхний уровень (GitLab #372)';

CREATE INDEX IF NOT EXISTS idx_project_code_parent ON project_code (parent_project_id) WHERE parent_project_id IS NOT NULL;

-- section: 0327_project_summary
ALTER TABLE project_code
  ADD COLUMN IF NOT EXISTS summary text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 1000),
  ADD COLUMN IF NOT EXISTS customer_name text NOT NULL DEFAULT '' CHECK (char_length(customer_name) <= 200);

COMMENT ON COLUMN project_code.summary IS 'Короткое описание проекта для шапки карточки (GitLab #372)';
COMMENT ON COLUMN project_code.customer_name IS 'Заказчик внешнего проекта, текстом (GitLab #372)';

-- section: 0328_project_logo
ALTER TABLE project_code
  ADD COLUMN IF NOT EXISTS logo_data bytea,
  ADD COLUMN IF NOT EXISTS logo_hash text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='project_code'::regclass AND conname='project_code_logo_chk') THEN
    ALTER TABLE project_code ADD CONSTRAINT project_code_logo_chk CHECK (
      (logo_data IS NULL AND logo_hash IS NULL)
      OR (logo_data IS NOT NULL AND logo_hash IS NOT NULL
          AND octet_length(logo_data) BETWEEN 1 AND 65536 AND logo_hash ~ '^[a-f0-9]{64}$')
    );
  END IF;
END $$;

COMMENT ON COLUMN project_code.logo_data IS 'Логотип проекта: JPEG 256×256 до 64 КБ (GitLab #372)';
COMMENT ON COLUMN project_code.logo_hash IS 'sha256 логотипа проекта — версия для браузера (GitLab #372)';

-- section: 0329_project_deploy_scheme
CREATE TABLE IF NOT EXISTS project_deploy_schemes (
  project_id  bigint PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  enabled     boolean NOT NULL DEFAULT true,
  review_on   text NOT NULL DEFAULT 'merged' CHECK (review_on IN ('opened', 'merged', 'deployed')),
  updated_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE project_deploy_schemes IS
  'Схема выкладки проекта: включена ли и что считать «На проверке» (GitLab #383)';

CREATE TABLE IF NOT EXISTS project_deploy_stages (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id  bigint NOT NULL REFERENCES project_deploy_schemes(project_id) ON DELETE CASCADE,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  position    smallint NOT NULL,
  name        text NOT NULL CHECK (name <> '' AND length(name) <= 40),
  kind        text NOT NULL CHECK (kind IN ('test', 'preprod', 'prod'))
);

COMMENT ON TABLE project_deploy_stages IS
  'Этапы схемы выкладки по порядку; номер этапа переживает правку схемы (GitLab #383)';

CREATE INDEX IF NOT EXISTS idx_project_deploy_stages_project ON project_deploy_stages (project_id, position);

CREATE TABLE IF NOT EXISTS project_deploy_targets (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stage_id     bigint NOT NULL REFERENCES project_deploy_stages(id) ON DELETE CASCADE,
  account_id   bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  repo_id      bigint REFERENCES git_repos(id) ON DELETE CASCADE,
  branch       text NOT NULL CHECK (branch <> '' AND length(branch) <= 250),
  environment  text NOT NULL CHECK (environment <> '' AND length(environment) <= 100)
);

COMMENT ON TABLE project_deploy_targets IS
  'Ветка и окружение GitLab этапа: repo_id NULL — для всех репозиториев проекта (GitLab #383)';

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_deploy_targets_repo
  ON project_deploy_targets (stage_id, COALESCE(repo_id, 0));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_deploy_schemes', 'project_deploy_stages', 'project_deploy_targets'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''app.current_account'', true)::bigint)
         WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0330_git_delivered_links
ALTER TABLE git_record_deliveries ADD COLUMN IF NOT EXISTS link_ids bigint[];

COMMENT ON COLUMN git_record_deliveries.link_ids IS
  'Связи с кодом (git_links.id), которые сейчас на окружении; NULL — состав неизвестен (GitLab #384)';

-- section: 0331_project_member_roles
CREATE TABLE IF NOT EXISTS project_member_roles (
  project_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('developer', 'team_lead', 'devops', 'designer', 'qa', 'product_manager', 'cto')),
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id, role)
);

COMMENT ON TABLE project_member_roles IS
  'Роли участника в проекте; на доступ и права не влияют (GitLab #397)';

CREATE INDEX IF NOT EXISTS idx_project_member_roles_user ON project_member_roles (user_id);

ALTER TABLE project_member_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_member_roles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON project_member_roles;
CREATE POLICY account_isolation ON project_member_roles
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON project_member_roles TO avateam_app;
  END IF;
END $$;

-- section: 0332_dev_sprint_capacity
ALTER TABLE dev_board_sprints ADD COLUMN IF NOT EXISTS capacity numeric
  CONSTRAINT dev_board_sprints_capacity_positive CHECK (capacity > 0);
ALTER TABLE boards ADD COLUMN IF NOT EXISTS capacity numeric
  CONSTRAINT boards_capacity_positive CHECK (capacity > 0);

COMMENT ON COLUMN dev_board_sprints.capacity IS
  'Сколько очков команда может взять в спринт; NULL — не указано (GitLab #391)';
COMMENT ON COLUMN boards.capacity IS
  'Ёмкость доски-спринта в очках; NULL — не указано или доска не спринт (GitLab #391)';

-- section: 0333_dev_product_releases
ALTER TABLE project_code ADD COLUMN IF NOT EXISTS is_product_root boolean NOT NULL DEFAULT false
  CONSTRAINT project_code_product_root_top CHECK (NOT is_product_root OR parent_project_id IS NULL);

COMMENT ON COLUMN project_code.is_product_root IS
  'Проект отмечен как сам продукт; у продукта не бывает родителя (GitLab #386)';

CREATE TABLE IF NOT EXISTS dev_releases (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  board_id    bigint NOT NULL UNIQUE REFERENCES boards(id) ON DELETE CASCADE,
  version     text CHECK (version IS NULL OR length(version) BETWEEN 1 AND 60),
  created_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_releases IS
  'Релиз продукта: доска вех продукта, собирающая задачи его проектов (GitLab #386)';

CREATE TABLE IF NOT EXISTS dev_release_tasks (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_id  bigint NOT NULL REFERENCES dev_releases(id) ON DELETE CASCADE,
  record_id   bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  added_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  added_at    timestamptz NOT NULL DEFAULT now(),
  removed_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  removed_at  timestamptz
);

COMMENT ON TABLE dev_release_tasks IS
  'Задачи других проектов в релизе продукта; на доступ не влияют (GitLab #386)';

CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_release_tasks_active
  ON dev_release_tasks (release_id, record_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dev_release_tasks_record
  ON dev_release_tasks (record_id) WHERE removed_at IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_releases', 'dev_release_tasks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''app.current_account'', true)::bigint)
         WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0334_dev_release_passport
ALTER TABLE dev_releases
  ADD COLUMN IF NOT EXISTS why text CHECK (why IS NULL OR length(why) BETWEEN 1 AND 2000),
  ADD COLUMN IF NOT EXISTS audience text CHECK (audience IS NULL OR length(audience) BETWEEN 1 AND 2000),
  ADD COLUMN IF NOT EXISTS success text CHECK (success IS NULL OR length(success) BETWEEN 1 AND 2000),
  ADD COLUMN IF NOT EXISTS owner_id bigint REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_by bigint REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS released_at timestamptz;

COMMENT ON COLUMN dev_releases.owner_id IS 'Ответственный за релиз: меняет паспорт и запускает; доступа к продукту не даёт (GitLab #392)';
COMMENT ON COLUMN dev_releases.started_at IS 'Когда релиз запущен; NULL — черновик (GitLab #392)';
COMMENT ON COLUMN dev_releases.released_at IS
  'Когда релиз выпущен. Доска закрыта без этой даты — релиз в архиве, а не выпущен (GitLab #392)';

UPDATE dev_releases rel SET released_at = b.closed_at
  FROM boards b JOIN board_results res ON res.board_id = b.id
 WHERE b.id = rel.board_id AND rel.released_at IS NULL AND b.closed_at = res.closed_at;

CREATE TABLE IF NOT EXISTS dev_release_scope (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_id    bigint NOT NULL REFERENCES dev_releases(id) ON DELETE CASCADE,
  record_id     bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  planned       boolean NOT NULL DEFAULT false,
  estimate      double precision,
  carried_from  bigint REFERENCES dev_releases(id) ON DELETE SET NULL,
  reason        text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  created_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (release_id, record_id)
);

COMMENT ON TABLE dev_release_scope IS
  'Пометки к задачам релиза: план на старте, оценка, перенос, причина. Состав не определяет (GitLab #392)';
COMMENT ON COLUMN dev_release_scope.planned IS 'Задача была в составе, когда релиз запустили';
COMMENT ON COLUMN dev_release_scope.estimate IS
  'Оценка на момент запуска. Показывать только тем, кому видно поле «Оценка»';

CREATE INDEX IF NOT EXISTS idx_dev_release_scope_record ON dev_release_scope (record_id);

ALTER TABLE dev_release_scope ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_release_scope FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON dev_release_scope;
CREATE POLICY account_isolation ON dev_release_scope
  USING (account_id = current_setting('app.current_account', true)::bigint)
  WITH CHECK (account_id = current_setting('app.current_account', true)::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_release_scope TO avateam_app;
  END IF;
END $$;

-- section: 0335_deploy_scheme_from_product
ALTER TABLE project_deploy_schemes ADD COLUMN IF NOT EXISTS use_product boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN project_deploy_schemes.use_product IS
  'Своя схема отложена: проект берёт схему продукта (GitLab #386)';

-- section: 0335_rls_child_tables
DO $$
BEGIN
  IF to_regclass('public.fin_operation_parts') IS NOT NULL THEN
    ALTER TABLE public.fin_operation_parts ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'fin_operation_parts'
         AND policyname = 'audit_finance_owner'
    ) THEN
      CREATE POLICY audit_finance_owner ON public.fin_operation_parts
        USING (
          NULLIF(current_setting('app.current_account', true), '')::bigint > 0
          AND NULLIF(current_setting('app.current_account', true), '')::bigint =
              NULLIF(current_setting('app.finance_owner_account', true), '')::bigint
        )
        WITH CHECK (
          NULLIF(current_setting('app.current_account', true), '')::bigint > 0
          AND NULLIF(current_setting('app.current_account', true), '')::bigint =
              NULLIF(current_setting('app.finance_owner_account', true), '')::bigint
        );
    END IF;
  END IF;

  IF to_regclass('public.record_actions') IS NOT NULL THEN
    ALTER TABLE public.record_actions ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'record_actions'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.record_actions
        USING (
          EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_actions.record_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_actions.record_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.record_assignees') IS NOT NULL THEN
    ALTER TABLE public.record_assignees ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'record_assignees'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.record_assignees
        USING (
          EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_assignees.record_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.users u
             WHERE u.id = public.record_assignees.user_id
               AND u.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_assignees.record_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.users u
             WHERE u.id = public.record_assignees.user_id
               AND u.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.record_links') IS NOT NULL THEN
    ALTER TABLE public.record_links ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'record_links'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.record_links
        USING (
          EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_links.from_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_links.to_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_links.from_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.record_links.to_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.email_attachments') IS NOT NULL THEN
    ALTER TABLE public.email_attachments ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'email_attachments'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.email_attachments
        USING (
          EXISTS (
            SELECT 1 FROM public.email_messages m
             WHERE m.id = public.email_attachments.message_id
               AND m.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.email_messages m
             WHERE m.id = public.email_attachments.message_id
               AND m.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.email_message_labels') IS NOT NULL THEN
    ALTER TABLE public.email_message_labels ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'email_message_labels'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.email_message_labels
        USING (
          EXISTS (
            SELECT 1 FROM public.email_messages m
             WHERE m.id = public.email_message_labels.message_id
               AND m.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.email_labels l
             WHERE l.id = public.email_message_labels.label_id
               AND l.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.email_messages m
             WHERE m.id = public.email_message_labels.message_id
               AND m.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.email_labels l
             WHERE l.id = public.email_message_labels.label_id
               AND l.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.dashboard_items') IS NOT NULL THEN
    ALTER TABLE public.dashboard_items ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'dashboard_items'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.dashboard_items
        USING (
          EXISTS (
            SELECT 1 FROM public.dashboards d
             WHERE d.id = public.dashboard_items.dashboard_id
               AND d.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.reports rep
             WHERE rep.id = public.dashboard_items.report_id
               AND rep.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.dashboards d
             WHERE d.id = public.dashboard_items.dashboard_id
               AND d.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.reports rep
             WHERE rep.id = public.dashboard_items.report_id
               AND rep.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.team_members') IS NOT NULL THEN
    ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'team_members'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.team_members
        USING (
          EXISTS (
            SELECT 1 FROM public.teams t
             WHERE t.id = public.team_members.team_id
               AND t.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.users u
             WHERE u.id = public.team_members.user_id
               AND u.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.teams t
             WHERE t.id = public.team_members.team_id
               AND t.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.users u
             WHERE u.id = public.team_members.user_id
               AND u.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;
END $$;

-- section: 0336_rls_and_integrity_complete
ALTER TABLE public.records ADD COLUMN IF NOT EXISTS sla_paused_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.records ADD COLUMN IF NOT EXISTS sla_paused_at TIMESTAMPTZ;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS shared BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
DECLARE
  fk_name text;
BEGIN
  IF to_regclass('public.documents') IS NOT NULL
     AND to_regclass('public.record_attachments') IS NOT NULL THEN
    FOR fk_name IN
      SELECT c.conname
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid = 'public.documents'::regclass
         AND c.confrelid = 'public.record_attachments'::regclass
         AND c.contype = 'f'
         AND a.attname = 'attachment_id'
         AND c.confdeltype <> 'n'
    LOOP
      EXECUTE format('ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS %I', fk_name);
    END LOOP;

    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid = 'public.documents'::regclass
         AND c.confrelid = 'public.record_attachments'::regclass
         AND c.contype = 'f'
         AND a.attname = 'attachment_id'
         AND c.confdeltype = 'n'
    ) THEN
      ALTER TABLE public.documents
        ADD CONSTRAINT documents_attachment_id_fkey
        FOREIGN KEY (attachment_id)
        REFERENCES public.record_attachments(id)
        ON DELETE SET NULL;
    END IF;
    CREATE INDEX IF NOT EXISTS idx_documents_attachment_id
      ON public.documents (attachment_id)
      WHERE attachment_id IS NOT NULL;
  END IF;
  IF to_regclass('public.outbox') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_outbox_event_id ON public.outbox (event_id);
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.buttons') IS NOT NULL THEN
    ALTER TABLE public.buttons ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'buttons'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.buttons
        USING (
          EXISTS (
            SELECT 1 FROM public.object_types ot
             WHERE ot.id = public.buttons.object_type_id
               AND ot.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.object_types ot
             WHERE ot.id = public.buttons.object_type_id
               AND ot.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.statuses') IS NOT NULL THEN
    ALTER TABLE public.statuses ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'statuses'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.statuses
        USING (
          EXISTS (
            SELECT 1 FROM public.status_sets ss
             WHERE ss.id = public.statuses.status_set_id
               AND ss.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.status_sets ss
             WHERE ss.id = public.statuses.status_set_id
               AND ss.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.status_transitions') IS NOT NULL THEN
    ALTER TABLE public.status_transitions ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'status_transitions'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.status_transitions
        USING (
          EXISTS (
            SELECT 1 FROM public.status_sets ss
             WHERE ss.id = public.status_transitions.status_set_id
               AND ss.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.status_sets ss
             WHERE ss.id = public.status_transitions.status_set_id
               AND ss.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.directory_values') IS NOT NULL THEN
    ALTER TABLE public.directory_values ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'directory_values'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.directory_values
        USING (
          EXISTS (
            SELECT 1 FROM public.directories d
             WHERE d.id = public.directory_values.directory_id
               AND d.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.directories d
             WHERE d.id = public.directory_values.directory_id
               AND d.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.data_tag_summaries') IS NOT NULL THEN
    ALTER TABLE public.data_tag_summaries ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'data_tag_summaries'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.data_tag_summaries
        USING (
          EXISTS (
            SELECT 1 FROM public.data_tags dt
             WHERE dt.id = public.data_tag_summaries.data_tag_id
               AND dt.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.data_tag_summaries.record_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.data_tags dt
             WHERE dt.id = public.data_tag_summaries.data_tag_id
               AND dt.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
          AND EXISTS (
            SELECT 1 FROM public.records r
             WHERE r.id = public.data_tag_summaries.record_id
               AND r.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.outbox') IS NOT NULL THEN
    ALTER TABLE public.outbox ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'outbox'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.outbox
        USING (
          EXISTS (
            SELECT 1 FROM public.domain_events de
             WHERE de.id = public.outbox.event_id
               AND de.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.domain_events de
             WHERE de.id = public.outbox.event_id
               AND de.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.email_binding_auto_replies') IS NOT NULL THEN
    ALTER TABLE public.email_binding_auto_replies ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'email_binding_auto_replies'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.email_binding_auto_replies
        USING (
          EXISTS (
            SELECT 1 FROM public.email_bindings eb
             WHERE eb.id = public.email_binding_auto_replies.binding_id
               AND eb.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.email_bindings eb
             WHERE eb.id = public.email_binding_auto_replies.binding_id
               AND eb.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;

  IF to_regclass('public.email_personal_auto_replies') IS NOT NULL THEN
    ALTER TABLE public.email_personal_auto_replies ENABLE ROW LEVEL SECURITY;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'email_personal_auto_replies'
         AND policyname = 'audit_account_isolation'
    ) THEN
      CREATE POLICY audit_account_isolation ON public.email_personal_auto_replies
        USING (
          EXISTS (
            SELECT 1 FROM public.email_mailboxes em
             WHERE em.id = public.email_personal_auto_replies.mailbox_id
               AND em.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.email_mailboxes em
             WHERE em.id = public.email_personal_auto_replies.mailbox_id
               AND em.account_id = (SELECT NULLIF(current_setting('app.current_account', true), '')::bigint)
          )
        );
    END IF;
  END IF;
END $$;

-- section: 0337_contract_template_fields
INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, 'signer', 'Подписант (в лице кого)', 'text', '{}'::jsonb, 'Реквизиты',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + 1
  FROM object_types ot
 WHERE ot.key = 'counterparty'
ON CONFLICT (object_type_id, key) DO NOTHING;

INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, v.key, v.name, v.type, '{}'::jsonb, 'Общий',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + v.ord
  FROM object_types ot
  CROSS JOIN (VALUES
    ('subject', 'Предмет договора',   'text', 1),
    ('start',   'Начало действия',    'date', 2),
    ('end',     'Окончание действия', 'date', 3)
  ) AS v(key, name, type, ord)
 WHERE ot.key = 'contract'
ON CONFLICT (object_type_id, key) DO NOTHING;

INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, v.key, v.name, v.type, '{}'::jsonb, 'Общий',
       COALESCE((SELECT MAX(position) FROM fields WHERE object_type_id = ot.id), 0) + v.ord
  FROM object_types ot
  CROSS JOIN (VALUES
    ('subject', 'Предмет договора',   'text', 1),
    ('end',     'Окончание действия', 'date', 2)
  ) AS v(key, name, type, ord)
 WHERE ot.key = 'deal'
ON CONFLICT (object_type_id, key) DO NOTHING;

-- section: 0338_counterparty_inn_fields
WITH target AS (
  SELECT ot.id AS object_type_id,
         COALESCE(
           (SELECT MIN(f.position) FROM fields f
             WHERE f.object_type_id = ot.id AND f.key IN ('ceo_post', 'signer')),
           COALESCE((SELECT MAX(f.position) + 1 FROM fields f WHERE f.object_type_id = ot.id), 0)
         ) AS insert_at
    FROM object_types ot
   WHERE ot.key = 'counterparty'
     AND NOT EXISTS (
       SELECT 1 FROM fields f WHERE f.object_type_id = ot.id AND f.key = 'inn'
     )
)
UPDATE fields f
   SET position = f.position + 6
  FROM target t
 WHERE f.object_type_id = t.object_type_id
   AND f.position >= t.insert_at;

INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, v.key, v.name, v.type, v.options::jsonb, 'Реквизиты',
       GREATEST(
         0,
         COALESCE(
           (SELECT MIN(f.position) FROM fields f
             WHERE f.object_type_id = ot.id AND f.key IN ('ceo_post', 'signer')) - 6,
           COALESCE((SELECT MAX(f.position) + 1 FROM fields f WHERE f.object_type_id = ot.id), 0)
         )
       ) + v.ord
  FROM object_types ot
  CROSS JOIN (VALUES
    ('inn',           'ИНН',                 'string', '{}', 0),
    ('kpp',           'КПП',                 'string', '{}', 1),
    ('ogrn',          'ОГРН / ОГРНИП',       'string', '{}', 2),
    ('legal_name',    'Полное наименование', 'text',   '{}', 3),
    ('legal_address', 'Юридический адрес',   'text',   '{}', 4),
    ('ceo',           'Руководитель',        'string', '{}', 5)
  ) AS v(key, name, type, options, ord)
 WHERE ot.key = 'counterparty'
ON CONFLICT (object_type_id, key) DO NOTHING;

INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id, ot.id, v.key, v.name, v.type, v.options::jsonb, 'Реквизиты',
       COALESCE((SELECT MAX(f.position) FROM fields f WHERE f.object_type_id = ot.id), 0) + v.ord
  FROM object_types ot
  CROSS JOIN (VALUES
    ('party_status',  'Статус в ЕГРЮЛ',      'list',   '{"values":["Действующая","Ликвидируется","Ликвидирована","Банкротство","Реорганизуется"]}', 1),
    ('bank_bik',      'БИК банка',           'string', '{}', 2),
    ('bank_name',     'Банк',                'string', '{}', 3),
    ('bank_account',  'Расчётный счёт',      'string', '{}', 4),
    ('bank_corr',     'Корр. счёт',          'string', '{}', 5)
  ) AS v(key, name, type, options, ord)
 WHERE ot.key = 'counterparty'
ON CONFLICT (object_type_id, key) DO NOTHING;

-- section: 0339_rbac_presets_and_support_lines
INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
SELECT ot.account_id,
       ot.id,
       'support_line',
       'Линия поддержки',
       'list',
       '{"values":["l1","l2"],"options":[{"value":"l1","label":"1-я линия"},{"value":"l2","label":"2-я линия"}],"default":"l1"}'::jsonb,
       'Обращение',
       COALESCE((SELECT MAX(f.position) + 1 FROM fields f WHERE f.object_type_id = ot.id), 0)
  FROM object_types ot
 WHERE ot.key = 'ticket'
ON CONFLICT (object_type_id, key) DO NOTHING;

WITH inserted_roles AS (
  INSERT INTO permission_roles (account_id, key, name, kind, active)
  SELECT a.id, r.key, r.name, 'custom', true
    FROM accounts a
    CROSS JOIN (VALUES
      ('dev-role',   'Разработчик'),
      ('support-l1', 'Техподдержка · 1-я линия'),
      ('support-l2', 'Техподдержка · 2-я линия'),
      ('sales-role', 'Менеджер продаж')
    ) AS r(key, name)
  ON CONFLICT (account_id, key) DO NOTHING
  RETURNING id, account_id, key
),
rule_spec(role_key, type_key, can_view, can_create, can_edit, can_delete, row_scope) AS (
  VALUES
    ('dev-role',   'task',         true,  true,  true,  false, 'all'),
    ('dev-role',   'project',      true,  true,  true,  false, 'all'),
    ('dev-role',   'ticket',       true,  false, true,  false, 'team'),
    ('dev-role',   'deal',         false, false, false, false, 'own'),
    ('dev-role',   'lead',         false, false, false, false, 'own'),
    ('dev-role',   'contract',     false, false, false, false, 'own'),
    ('dev-role',   'counterparty', false, false, false, false, 'own'),
    ('dev-role',   'contact',      false, false, false, false, 'own'),
    ('dev-role',   'meeting',      false, false, false, false, 'own'),
    ('dev-role',   'goal',         false, false, false, false, 'own'),

    ('support-l1', 'ticket',       true,  true,  true,  false, 'all'),
    ('support-l1', 'contact',      true,  true,  true,  false, 'all'),
    ('support-l1', 'counterparty', true,  true,  true,  false, 'all'),
    ('support-l1', 'task',         true,  true,  true,  false, 'own'),
    ('support-l1', 'deal',         false, false, false, false, 'own'),
    ('support-l1', 'lead',         false, false, false, false, 'own'),
    ('support-l1', 'contract',     false, false, false, false, 'own'),
    ('support-l1', 'project',      false, false, false, false, 'own'),
    ('support-l1', 'meeting',      false, false, false, false, 'own'),
    ('support-l1', 'goal',         false, false, false, false, 'own'),

    ('support-l2', 'ticket',       true,  true,  true,  false, 'all'),
    ('support-l2', 'contact',      true,  true,  true,  false, 'all'),
    ('support-l2', 'counterparty', true,  true,  true,  false, 'all'),
    ('support-l2', 'task',         true,  true,  true,  false, 'team'),
    ('support-l2', 'project',      true,  false, false, false, 'all'),
    ('support-l2', 'deal',         false, false, false, false, 'own'),
    ('support-l2', 'lead',         false, false, false, false, 'own'),
    ('support-l2', 'contract',     false, false, false, false, 'own'),
    ('support-l2', 'meeting',      false, false, false, false, 'own'),
    ('support-l2', 'goal',         false, false, false, false, 'own'),

    ('sales-role', 'deal',         true,  true,  true,  false, 'team'),
    ('sales-role', 'lead',         true,  true,  true,  false, 'team'),
    ('sales-role', 'contact',      true,  true,  true,  false, 'team'),
    ('sales-role', 'counterparty', true,  true,  true,  false, 'team'),
    ('sales-role', 'contract',     true,  true,  true,  false, 'team'),
    ('sales-role', 'meeting',      true,  true,  true,  false, 'team'),
    ('sales-role', 'task',         true,  true,  true,  false, 'team'),
    ('sales-role', 'ticket',       false, false, false, false, 'own'),
    ('sales-role', 'project',      false, false, false, false, 'own'),
    ('sales-role', 'goal',         false, false, false, false, 'own')
)
INSERT INTO permission_role_rules
  (permission_role_id, account_id, object_type_id, can_view, can_create, can_edit, can_delete, row_scope)
SELECT ir.id, ir.account_id, ot.id, rs.can_view, rs.can_create, rs.can_edit, rs.can_delete, rs.row_scope
  FROM inserted_roles ir
  JOIN rule_spec rs ON rs.role_key = ir.key
  JOIN object_types ot ON ot.account_id = ir.account_id AND ot.key = rs.type_key
ON CONFLICT (permission_role_id, object_type_id) DO NOTHING;

-- section: 0340_dev_intake_reject_code
ALTER TABLE dev_intake_state
  ADD COLUMN IF NOT EXISTS reject_code TEXT
    CHECK (reject_code IS NULL OR reject_code IN ('done', 'not_reproduced', 'duplicate', 'wont_do', 'by_design', 'no_data')),
  ADD COLUMN IF NOT EXISTS gitlab_closed BOOLEAN;

COMMENT ON COLUMN dev_intake_state.reject_code IS 'Причина отклонения из перечня; NULL — свободный текст прежних отклонений (GitLab #381)';
COMMENT ON COLUMN dev_intake_state.gitlab_closed IS 'ERP закрыл связанную задачу GitLab при отклонении; NULL — не записано (GitLab #381)';

UPDATE dev_intake_state dis SET reject_code = known.code
  FROM (VALUES
    ('done', 'Уже сделано'),
    ('not_reproduced', 'Не воспроизводится'),
    ('duplicate', 'Дубль другой задачи'),
    ('wont_do', 'Не будем делать'),
    ('by_design', 'Не баг — так задумано'),
    ('no_data', 'Мало данных')
  ) AS known(code, label)
 WHERE dis.state = 'rejected' AND dis.reject_code IS NULL
   AND (dis.reject_reason = known.label OR starts_with(dis.reject_reason, known.label || ':'));

-- section: 0341_plain_board_names
CREATE TABLE IF NOT EXISTS plain_names_0341 (
  source    TEXT NOT NULL,
  row_id    BIGINT NOT NULL,
  old_value TEXT NOT NULL,
  new_value TEXT NOT NULL,
  PRIMARY KEY (source, row_id)
);

COMMENT ON TABLE plain_names_0341 IS 'Журнал отката: названия и цели до того, как из них убрали эмодзи';

WITH texts AS (
  SELECT 'boards.name' AS source, id AS row_id, name AS old_value FROM boards
  UNION ALL SELECT 'boards.goal', id, goal FROM boards WHERE goal IS NOT NULL
  UNION ALL SELECT 'board_columns.name', id, name FROM board_columns
  UNION ALL SELECT 'dev_board_sprints.name', id, name FROM dev_board_sprints
  UNION ALL SELECT 'dev_board_sprints.goal', id, goal FROM dev_board_sprints
),
stripped AS (
  SELECT source, row_id, old_value,
         regexp_replace(old_value, E'[\U0001F000-\U0001FAFF☀-➿⌚⌛⏩-⏺▶◀⬅-⬇⬛⬜⭐⭕️‍⃣\U000E0020-\U000E007F]', '', 'g') AS plain
    FROM texts
),
cleaned AS (
  SELECT source, row_id, old_value, btrim(regexp_replace(plain, '[ \t]{2,}', ' ', 'g'), E' \t\r\n') AS new_value
    FROM stripped
   WHERE plain <> old_value
)
INSERT INTO plain_names_0341 (source, row_id, old_value, new_value)
SELECT source, row_id, old_value, new_value
  FROM cleaned
 WHERE new_value <> '' OR source LIKE '%.goal'
ON CONFLICT (source, row_id) DO NOTHING;

UPDATE boards t SET name = s.new_value
  FROM plain_names_0341 s WHERE s.source = 'boards.name' AND t.id = s.row_id AND t.name = s.old_value;
UPDATE boards t SET goal = NULLIF(s.new_value, '')
  FROM plain_names_0341 s WHERE s.source = 'boards.goal' AND t.id = s.row_id AND t.goal = s.old_value;
UPDATE board_columns t SET name = s.new_value
  FROM plain_names_0341 s WHERE s.source = 'board_columns.name' AND t.id = s.row_id AND t.name = s.old_value;
UPDATE dev_board_sprints t SET name = s.new_value
  FROM plain_names_0341 s WHERE s.source = 'dev_board_sprints.name' AND t.id = s.row_id AND t.name = s.old_value;
UPDATE dev_board_sprints t SET goal = s.new_value
  FROM plain_names_0341 s WHERE s.source = 'dev_board_sprints.goal' AND t.id = s.row_id AND t.goal = s.old_value;

-- section: 0342_dev_sprint_unplanned_meta
ALTER TABLE dev_sprint_records
  ADD COLUMN IF NOT EXISTS decided_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS unplanned_reason TEXT,
  ADD COLUMN IF NOT EXISTS displaced_record_ids BIGINT[] NOT NULL DEFAULT '{}'::bigint[];

COMMENT ON COLUMN dev_sprint_records.decided_by IS
  'Кто принял решение добавить задачу в активный спринт вне плана (GitLab #406); NULL — по умолчанию added_by.';
COMMENT ON COLUMN dev_sprint_records.unplanned_reason IS
  'Краткое пояснение, почему задача добавлена в спринт после его запуска (GitLab #406).';
COMMENT ON COLUMN dev_sprint_records.displaced_record_ids IS
  'Номера задач, снятых с активного спринта ради этой задачи вне плана (GitLab #406).';

-- section: 0343_dev_version_feedback
ALTER TABLE git_deployments
  ADD COLUMN IF NOT EXISTS subscribers_notified_at timestamptz;

CREATE TABLE IF NOT EXISTS dev_version_ratings (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  product_id     bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  version_key    text   NOT NULL CHECK (version_key ~ '^(deploy|release):[1-9][0-9]*$'),
  deployment_id  bigint REFERENCES git_deployments(id) ON DELETE CASCADE,
  release_id     bigint REFERENCES dev_releases(id) ON DELETE CASCADE,
  user_id        bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating         text   NOT NULL CHECK (rating IN ('ok', 'minor', 'major')),
  comment        text   CHECK (comment IS NULL OR length(comment) BETWEEN 1 AND 2000),
  task_id        bigint REFERENCES records(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dev_version_ratings_target_chk CHECK (
    (deployment_id IS NOT NULL AND version_key = 'deploy:' || deployment_id::text)
    OR (release_id IS NOT NULL AND version_key = 'release:' || release_id::text)
  ),
  UNIQUE (account_id, product_id, version_key, user_id)
);

COMMENT ON TABLE dev_version_ratings IS
  'Оценка сборки командой (работает / мелкие / серьёзные проблемы) и ссылка на задачу в «Разбор» (GitLab #393)';

CREATE INDEX IF NOT EXISTS idx_dev_version_ratings_lookup
  ON dev_version_ratings (account_id, product_id, version_key);
CREATE INDEX IF NOT EXISTS idx_dev_version_ratings_task
  ON dev_version_ratings (task_id) WHERE task_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS dev_version_comments (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  product_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  version_key text   NOT NULL CHECK (version_key ~ '^(deploy|release):[1-9][0-9]*$'),
  author_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  body        text   NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_version_comments IS
  'Обсуждение конкретной версии/сборки продукта на странице версии (GitLab #393)';

CREATE INDEX IF NOT EXISTS idx_dev_version_comments_lookup
  ON dev_version_comments (account_id, product_id, version_key, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS dev_product_subscriptions (
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  product_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, product_id, user_id)
);

COMMENT ON TABLE dev_product_subscriptions IS
  'Подписка сотрудника на уведомления о новых выкладках и релизах продукта (GitLab #393)';

CREATE INDEX IF NOT EXISTS idx_dev_product_subscriptions_user
  ON dev_product_subscriptions (account_id, user_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_version_ratings', 'dev_version_comments', 'dev_product_subscriptions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''app.current_account'', true)::bigint)
         WITH CHECK (account_id = current_setting(''app.current_account'', true)::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0344_dev_ideas
CREATE TABLE IF NOT EXISTS dev_ideas (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id        bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id        bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  title             text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  summary           text   NOT NULL DEFAULT '' CHECK (length(summary) <= 600),
  problem           text   NOT NULL DEFAULT '' CHECK (length(problem) <= 4000),
  audience          text   NOT NULL DEFAULT '' CHECK (length(audience) <= 500),
  audience_note     text   NOT NULL DEFAULT '' CHECK (length(audience_note) <= 300),
  success_criteria  text   NOT NULL DEFAULT '' CHECK (length(success_criteria) <= 2000),
  source_label      text   NOT NULL DEFAULT '' CHECK (length(source_label) <= 200),
  estimate_hint     text   NOT NULL DEFAULT '' CHECK (length(estimate_hint) <= 80),
  status            text   NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'discussing', 'ready', 'accepted', 'postponed', 'rejected')),
  decision_reason   text   CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) <= 2000),
  release_board_id  bigint REFERENCES boards(id) ON DELETE SET NULL,
  epic_record_id    bigint REFERENCES records(id) ON DELETE SET NULL,
  created_by        bigint REFERENCES users(id) ON DELETE SET NULL,
  decided_by        bigint REFERENCES users(id) ON DELETE SET NULL,
  decided_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_ideas IS
  'Замыслы (идеи продукта) в разделе «Разработка» до решения «делаем» (GitLab #399)';

CREATE INDEX IF NOT EXISTS idx_dev_ideas_project_status
  ON dev_ideas (account_id, project_id, status, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS dev_idea_options (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id     bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idea_id        bigint NOT NULL REFERENCES dev_ideas(id) ON DELETE CASCADE,
  label          text   NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 12),
  title          text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  details        text   NOT NULL DEFAULT '' CHECK (length(details) <= 600),
  estimate_hint  text   NOT NULL DEFAULT '' CHECK (length(estimate_hint) <= 80),
  position       integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_idea_options IS
  'Варианты решения замысла с оценкой и описанием (GitLab #399)';

CREATE INDEX IF NOT EXISTS idx_dev_idea_options_idea
  ON dev_idea_options (account_id, idea_id, position ASC, id ASC);

CREATE TABLE IF NOT EXISTS dev_idea_votes (
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idea_id     bigint NOT NULL REFERENCES dev_ideas(id) ON DELETE CASCADE,
  option_id   bigint NOT NULL REFERENCES dev_idea_options(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, idea_id, user_id)
);

COMMENT ON TABLE dev_idea_votes IS
  'Голос сотрудника за вариант замысла — один голос на человека и замысел (GitLab #399)';

CREATE INDEX IF NOT EXISTS idx_dev_idea_votes_option
  ON dev_idea_votes (account_id, option_id);

CREATE TABLE IF NOT EXISTS dev_idea_comments (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idea_id     bigint NOT NULL REFERENCES dev_ideas(id) ON DELETE CASCADE,
  author_id   bigint REFERENCES users(id) ON DELETE SET NULL,
  body        text   NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_idea_comments IS
  'Обсуждение замысла командой (GitLab #399)';

CREATE INDEX IF NOT EXISTS idx_dev_idea_comments_idea
  ON dev_idea_comments (account_id, idea_id, created_at DESC, id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_ideas', 'dev_idea_options', 'dev_idea_votes', 'dev_idea_comments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0345_dev_wiki_release_pages
ALTER TABLE dev_wiki_pages
  ADD COLUMN IF NOT EXISTS project_id bigint REFERENCES records(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS release_board_id bigint REFERENCES boards(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_wiki_pages_release_board
  ON dev_wiki_pages (account_id, release_board_id)
  WHERE release_board_id IS NOT NULL AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_pages_project
  ON dev_wiki_pages (account_id, project_id)
  WHERE project_id IS NOT NULL;

-- section: 0346_dev_agent_runs
CREATE TABLE IF NOT EXISTS dev_agent_runs (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id          bigint REFERENCES records(id) ON DELETE SET NULL,
  agent_user_id       bigint REFERENCES users(id) ON DELETE SET NULL,
  initiator_id        bigint REFERENCES users(id) ON DELETE SET NULL,
  title               text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  version_label       text   NOT NULL DEFAULT '' CHECK (length(version_label) <= 120),
  scope_summary       text   NOT NULL DEFAULT '' CHECK (length(scope_summary) <= 2000),
  status              text   NOT NULL DEFAULT 'completed'
                        CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  screens_checked     integer NOT NULL DEFAULT 0 CHECK (screens_checked >= 0),
  actions_count       integer NOT NULL DEFAULT 0 CHECK (actions_count >= 0),
  duplicates_skipped  integer NOT NULL DEFAULT 0 CHECK (duplicates_skipped >= 0),
  tokens_used         integer NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
  duration_sec        integer CHECK (duration_sec IS NULL OR duration_sec >= 0),
  recording_url       text CHECK (recording_url IS NULL OR length(recording_url) <= 1000),
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_agent_runs IS
  'Прогон QA/dev-агента: охват, расход токенов/времени и итоги разбора (GitLab #382)';

CREATE INDEX IF NOT EXISTS idx_dev_agent_runs_project_started
  ON dev_agent_runs (account_id, project_id, started_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS dev_agent_run_items (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  run_id      bigint NOT NULL REFERENCES dev_agent_runs(id) ON DELETE CASCADE,
  record_id   bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  step_number integer CHECK (step_number IS NULL OR step_number >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, run_id, record_id)
);

COMMENT ON TABLE dev_agent_run_items IS
  'Найденные в прогоне агента задачи и шаг сценария (GitLab #382)';

CREATE INDEX IF NOT EXISTS idx_dev_agent_run_items_run
  ON dev_agent_run_items (account_id, run_id, step_number ASC NULLS LAST, id ASC);

CREATE INDEX IF NOT EXISTS idx_dev_agent_run_items_record
  ON dev_agent_run_items (account_id, record_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_agent_runs', 'dev_agent_run_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;
END $$;

-- section: 0347_mcp_idempotency_keys
CREATE TABLE IF NOT EXISTS mcp_idempotency_keys (
  account_id      bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id         bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tool_name       text NOT NULL CHECK (length(tool_name) BETWEEN 1 AND 120),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  request_hash    text NOT NULL CHECK (length(request_hash) = 64),
  status          text NOT NULL CHECK (status IN ('pending', 'completed')),
  response_json   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (account_id, user_id, tool_name, idempotency_key)
);

COMMENT ON TABLE mcp_idempotency_keys IS
  'Ключи повтора (idempotencyKey) для мутирующих MCP-инструментов (GitLab #457)';

CREATE INDEX IF NOT EXISTS idx_mcp_idempotency_keys_expires
  ON mcp_idempotency_keys (expires_at);

DO $$
BEGIN
  ALTER TABLE mcp_idempotency_keys ENABLE ROW LEVEL SECURITY;
  ALTER TABLE mcp_idempotency_keys FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON mcp_idempotency_keys;
  CREATE POLICY account_isolation ON mcp_idempotency_keys
    USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
    WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_idempotency_keys TO avateam_app;
  END IF;
END $$;

-- section: 0348_dev_incidents
CREATE TABLE IF NOT EXISTS dev_incidents (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id           bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id           bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  title                text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  severity             text   NOT NULL DEFAULT 'P1' CHECK (severity IN ('P0', 'P1', 'P2', 'P3')),
  status               text   NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'mitigated', 'resolved')),
  started_at           timestamptz NOT NULL DEFAULT now(),
  resolved_at          timestamptz,
  impact               text   NOT NULL DEFAULT '',
  affected             text   NOT NULL DEFAULT '',
  root_cause           text   NOT NULL DEFAULT '',
  lesson               text   NOT NULL DEFAULT '',
  deployment_id        bigint REFERENCES git_deployments(id) ON DELETE SET NULL,
  deploy_ref           text   NOT NULL DEFAULT '',
  fix_record_id        bigint REFERENCES records(id) ON DELETE SET NULL,
  postmortem_record_id bigint REFERENCES records(id) ON DELETE SET NULL,
  author_id            bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dev_incidents_resolved_after_start CHECK (resolved_at IS NULL OR resolved_at >= started_at)
);

COMMENT ON TABLE dev_incidents IS
  'Производственные сбои проектов разработки: выкладка, причина, урок и связанные задачи (GitLab #448)';

CREATE INDEX IF NOT EXISTS idx_dev_incidents_project
  ON dev_incidents (account_id, project_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_dev_incidents_status
  ON dev_incidents (account_id, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_dev_incidents_deployment
  ON dev_incidents (deployment_id) WHERE deployment_id IS NOT NULL;

DO $$
DECLARE
  seq_name text;
BEGIN
  ALTER TABLE dev_incidents ENABLE ROW LEVEL SECURITY;
  ALTER TABLE dev_incidents FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON dev_incidents;
  CREATE POLICY account_isolation ON dev_incidents
    USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
    WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_incidents TO avateam_app;
    seq_name := pg_get_serial_sequence('dev_incidents', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
    END IF;
  END IF;
END $$;

-- section: 0349_builtin_template_number_rules
UPDATE document_templates
   SET settings = jsonb_build_object(
         'series', '',
         'numberRule', CASE system_key
           WHEN 'partner' THEN '{seq:2}/{mm}-{yy}/РФ'
           WHEN 'nda'     THEN '{seq:2}-{mm}/{yyyy}'
         END
       ),
       updated_at = now()
 WHERE system_key IN ('partner', 'nda')
   AND format = 'docx'
   AND updated_at = created_at
   AND COALESCE(btrim(settings->>'series'), '') = ''
   AND (
     NULLIF(btrim(settings->>'numberRule'), '') IS NULL
     OR btrim(settings->>'numberRule') IN ('{seq:3}/{yy}', '{серия}-{seq:3}/{yy}')
   );

-- section: 0350_mcp_action_log
CREATE TABLE IF NOT EXISTS mcp_action_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  api_key_id    bigint REFERENCES api_keys(id) ON DELETE SET NULL,
  agent_run_id  bigint,
  tool_name     text NOT NULL CHECK (length(tool_name) BETWEEN 1 AND 120),
  record_id     bigint,
  status        text NOT NULL CHECK (status IN ('ok', 'error', 'dry_run')),
  summary       text NOT NULL DEFAULT '' CHECK (length(summary) <= 2000),
  duration_ms   integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE mcp_action_log IS
  'Журнал вызовов MCP-инструментов агентами: кто, каким ключом, что вызвал и итог (GitLab #458)';

CREATE INDEX IF NOT EXISTS idx_mcp_action_log_account_created
  ON mcp_action_log (account_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_mcp_action_log_user_created
  ON mcp_action_log (account_id, user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_mcp_action_log_api_key
  ON mcp_action_log (account_id, api_key_id, created_at DESC, id DESC)
  WHERE api_key_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mcp_action_log_agent_run
  ON mcp_action_log (account_id, agent_run_id, created_at DESC, id DESC)
  WHERE agent_run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mcp_action_log_tool
  ON mcp_action_log (account_id, tool_name, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_mcp_action_log_record
  ON mcp_action_log (account_id, record_id, created_at DESC, id DESC)
  WHERE record_id IS NOT NULL;

DO $$
DECLARE
  seq_name text;
BEGIN
  ALTER TABLE mcp_action_log ENABLE ROW LEVEL SECURITY;
  ALTER TABLE mcp_action_log FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON mcp_action_log;
  CREATE POLICY account_isolation ON mcp_action_log
    USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
    WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_action_log TO avateam_app;
    seq_name := pg_get_serial_sequence('mcp_action_log', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
    END IF;
  END IF;
END $$;

-- section: 0351_dev_release_close_decisions
ALTER TABLE dev_releases
  ADD COLUMN IF NOT EXISTS close_decisions jsonb;

COMMENT ON COLUMN dev_releases.close_decisions IS
  'Неизменяемый снимок решений по незакрытым задачам при закрытии релиза: decisions[] и summary (GitLab #427)';

-- section: 0352_dev_epics
CREATE TABLE IF NOT EXISTS dev_epics (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_id          bigint REFERENCES dev_releases(id) ON DELETE SET NULL,
  project_id          bigint REFERENCES records(id) ON DELETE SET NULL,
  title               text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  outcome_description text   NOT NULL DEFAULT '' CHECK (length(outcome_description) <= 4000),
  owner_id            bigint REFERENCES users(id) ON DELETE SET NULL,
  status              text   NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'active', 'done', 'archived')),
  created_by          bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_epics IS
  'Эпик — крупная работа внутри релиза продукта (GitLab #414)';
COMMENT ON COLUMN dev_epics.outcome_description IS
  'Ожидаемый результат эпика; обязателен вместе с релизом для запуска эпика';

CREATE INDEX IF NOT EXISTS idx_dev_epics_release
  ON dev_epics (account_id, release_id, status, id DESC);

CREATE INDEX IF NOT EXISTS idx_dev_epics_project
  ON dev_epics (account_id, project_id, status, id DESC)
  WHERE project_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS dev_epic_tasks (
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  epic_id     bigint NOT NULL REFERENCES dev_epics(id) ON DELETE CASCADE,
  record_id   bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (epic_id, record_id)
);

COMMENT ON TABLE dev_epic_tasks IS
  'Связь задач с эпиком; задачи остаются в своих проектах и спринтах, права не меняются (GitLab #414)';

CREATE INDEX IF NOT EXISTS idx_dev_epic_tasks_record
  ON dev_epic_tasks (account_id, record_id);

DO $$
DECLARE
  t text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_epics', 'dev_epic_tasks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    seq_name := pg_get_serial_sequence('dev_epics', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
    END IF;
  END IF;
END $$;

-- section: 0353_dev_decisions
CREATE TABLE IF NOT EXISTS dev_decisions (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id        bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id        bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  number            integer NOT NULL CHECK (number > 0),
  title             text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  decision          text   NOT NULL DEFAULT '' CHECK (length(decision) <= 10000),
  rationale         text   NOT NULL DEFAULT '' CHECK (length(rationale) <= 10000),
  status            text   NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'superseded', 'revoked')),
  superseded_by_id  bigint REFERENCES dev_decisions(id) ON DELETE SET NULL,
  decided_by        bigint REFERENCES users(id) ON DELETE SET NULL,
  decided_at        timestamptz NOT NULL DEFAULT now(),
  release_id        bigint REFERENCES dev_releases(id) ON DELETE SET NULL,
  wiki_page_id      bigint REFERENCES dev_wiki_pages(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, project_id, number),
  CONSTRAINT dev_decisions_no_self_supersede CHECK (superseded_by_id IS NULL OR superseded_by_id <> id)
);

COMMENT ON TABLE dev_decisions IS
  'Журнал решений проекта (ADR): принятое решение, обоснование, статус и замена (GitLab #433)';

CREATE INDEX IF NOT EXISTS idx_dev_decisions_project_status
  ON dev_decisions (account_id, project_id, status, number DESC);

CREATE INDEX IF NOT EXISTS idx_dev_decisions_wiki
  ON dev_decisions (account_id, wiki_page_id)
  WHERE wiki_page_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS dev_decision_records (
  account_id   bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  decision_id  bigint NOT NULL REFERENCES dev_decisions(id) ON DELETE CASCADE,
  record_id    bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  PRIMARY KEY (decision_id, record_id)
);

COMMENT ON TABLE dev_decision_records IS
  'Связь решений (ADR) с задачами проекта; на права доступа не влияет (GitLab #433)';

CREATE INDEX IF NOT EXISTS idx_dev_decision_records_record
  ON dev_decision_records (account_id, record_id);

DO $$
DECLARE
  t text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_decisions', 'dev_decision_records'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    seq_name := pg_get_serial_sequence('dev_decisions', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
    END IF;
  END IF;
END $$;

-- section: 0354_dev_saved_views
CREATE TABLE IF NOT EXISTS dev_saved_views (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id  bigint REFERENCES records(id) ON DELETE CASCADE,
  owner_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        text   NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  visibility  text   NOT NULL DEFAULT 'private'
                CHECK (visibility IN ('private', 'project')),
  filters     jsonb  NOT NULL DEFAULT '{}'::jsonb,
  group_by    text   CHECK (group_by IS NULL OR length(group_by) <= 64),
  sort_by     text   CHECK (sort_by IS NULL OR length(sort_by) <= 64),
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_saved_views IS
  'Сохранённые виды отбора задач разработки: личные и общие для проекта (GitLab #415)';
COMMENT ON COLUMN dev_saved_views.visibility IS
  'private — виден только автору; project — виден сотрудникам с доступом к проекту';

CREATE INDEX IF NOT EXISTS idx_dev_saved_views_owner
  ON dev_saved_views (account_id, owner_id, archived_at, id DESC);

CREATE INDEX IF NOT EXISTS idx_dev_saved_views_project
  ON dev_saved_views (account_id, project_id, visibility, archived_at, id DESC)
  WHERE project_id IS NOT NULL;

DO $$
DECLARE
  seq_name text;
BEGIN
  ALTER TABLE dev_saved_views ENABLE ROW LEVEL SECURITY;
  ALTER TABLE dev_saved_views FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON dev_saved_views;
  CREATE POLICY account_isolation ON dev_saved_views
    USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
    WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_saved_views TO avateam_app;
    seq_name := pg_get_serial_sequence('dev_saved_views', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
    END IF;
  END IF;
END $$;

-- section: 0355_dev_external_deliveries
CREATE TABLE IF NOT EXISTS dev_customer_deliveries (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id          bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  customer_record_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  contract_record_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  release_id          bigint REFERENCES dev_releases(id) ON DELETE SET NULL,
  version_label       text   NOT NULL CHECK (length(btrim(version_label)) BETWEEN 1 AND 120),
  environment         text   NOT NULL DEFAULT 'prod' CHECK (length(btrim(environment)) BETWEEN 1 AND 60),
  delivered_at        timestamptz,
  status              text   NOT NULL DEFAULT 'planned'
                        CHECK (status IN ('planned', 'delivered', 'rolled_back')),
  composition         jsonb  NOT NULL DEFAULT '[]'::jsonb,
  checklist           jsonb  NOT NULL DEFAULT '[]'::jsonb,
  instructions        text   NOT NULL DEFAULT '' CHECK (length(instructions) <= 20000),
  known_issues        text   NOT NULL DEFAULT '' CHECK (length(known_issues) <= 10000),
  created_by          bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_customer_deliveries IS
  'Поставка релиза заказчику: версия, среда, состав, чек-лист установки/обновления/отката, инструкция и известные ограничения (GitLab #418, #449)';

CREATE INDEX IF NOT EXISTS idx_dev_customer_deliveries_project
  ON dev_customer_deliveries (account_id, project_id, delivered_at DESC NULLS FIRST, id DESC);

CREATE INDEX IF NOT EXISTS idx_dev_customer_deliveries_customer
  ON dev_customer_deliveries (account_id, customer_record_id, delivered_at DESC NULLS LAST, id DESC)
  WHERE customer_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_customer_deliveries_contract
  ON dev_customer_deliveries (account_id, contract_record_id, delivered_at DESC NULLS LAST, id DESC)
  WHERE contract_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_customer_deliveries_release
  ON dev_customer_deliveries (account_id, release_id)
  WHERE release_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS dev_customer_promises (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id          bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  customer_record_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  contract_record_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  release_id          bigint REFERENCES dev_releases(id) ON DELETE SET NULL,
  title               text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  promised_date       date,
  status              text   NOT NULL DEFAULT 'open'
                        CHECK (status IN ('open', 'delivered', 'at_risk', 'missed')),
  notes               text   NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
  created_by          bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_customer_promises IS
  'Обещания заказчику внешнего проекта со сроком и привязкой к релизу (GitLab #418)';

CREATE INDEX IF NOT EXISTS idx_dev_customer_promises_project
  ON dev_customer_promises (account_id, project_id, status, promised_date NULLS LAST, id DESC);

CREATE INDEX IF NOT EXISTS idx_dev_customer_promises_customer
  ON dev_customer_promises (account_id, customer_record_id, status)
  WHERE customer_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_customer_promises_contract
  ON dev_customer_promises (account_id, contract_record_id, status)
  WHERE contract_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_customer_promises_release
  ON dev_customer_promises (account_id, release_id)
  WHERE release_id IS NOT NULL;

DO $$
DECLARE
  t text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_customer_deliveries', 'dev_customer_promises'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      seq_name := pg_get_serial_sequence(t, 'id');
      IF seq_name IS NOT NULL THEN
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
      END IF;
    END IF;
  END LOOP;
END $$;

-- section: 0356_dev_release_changelog_kb
CREATE TABLE IF NOT EXISTS changelog_entries (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_id    bigint REFERENCES dev_releases(id) ON DELETE SET NULL,
  slug          text   NOT NULL CHECK (length(btrim(slug)) BETWEEN 1 AND 120),
  section       text   NOT NULL DEFAULT 'Разработка' CHECK (length(btrim(section)) BETWEEN 1 AND 80),
  kind          text   NOT NULL DEFAULT 'new' CHECK (kind IN ('new', 'fix')),
  title         text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  body          text   NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
  version       text   CHECK (version IS NULL OR length(btrim(version)) BETWEEN 1 AND 60),
  published_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  published_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, slug)
);

COMMENT ON TABLE changelog_entries IS
  'Опубликованные записи «Что нового» по релизам аккаунта (GitLab #419)';

CREATE INDEX IF NOT EXISTS idx_changelog_entries_account_published
  ON changelog_entries (account_id, published_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS dev_release_publications (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  release_id          bigint NOT NULL REFERENCES dev_releases(id) ON DELETE CASCADE,
  draft_title         text   NOT NULL DEFAULT '' CHECK (length(draft_title) <= 300),
  draft_body          text   NOT NULL DEFAULT '' CHECK (length(draft_body) <= 10000),
  published_at        timestamptz,
  published_by        bigint REFERENCES users(id) ON DELETE SET NULL,
  changelog_entry_id  bigint REFERENCES changelog_entries(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, release_id)
);

COMMENT ON TABLE dev_release_publications IS
  'Черновик и статус публикации релиза в «Что нового» (GitLab #419)';

CREATE INDEX IF NOT EXISTS idx_dev_release_publications_release
  ON dev_release_publications (account_id, release_id);

CREATE TABLE IF NOT EXISTS dev_task_kb_impacts (
  account_id      bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id       bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  wiki_page_id    bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  update_task_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, wiki_page_id)
);

COMMENT ON TABLE dev_task_kb_impacts IS
  'Статьи вики и базы знаний, затронутые задачей разработки, и задача на их обновление после релиза (GitLab #419)';

CREATE INDEX IF NOT EXISTS idx_dev_task_kb_impacts_account_record
  ON dev_task_kb_impacts (account_id, record_id);

CREATE INDEX IF NOT EXISTS idx_dev_task_kb_impacts_account_page
  ON dev_task_kb_impacts (account_id, wiki_page_id);

CREATE INDEX IF NOT EXISTS idx_dev_task_kb_impacts_update_task
  ON dev_task_kb_impacts (account_id, update_task_id)
  WHERE update_task_id IS NOT NULL;

DO $$
DECLARE
  t text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY['changelog_entries', 'dev_release_publications', 'dev_task_kb_impacts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      IF t <> 'dev_task_kb_impacts' THEN
        seq_name := pg_get_serial_sequence(t, 'id');
        IF seq_name IS NOT NULL THEN
          EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
        END IF;
      END IF;
    END IF;
  END LOOP;
END $$;

-- section: 0357_dev_design_and_repo_docs
CREATE TABLE IF NOT EXISTS dev_task_design (
  record_id       bigint PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  account_id      bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  design_task_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  figma_url       text CHECK (
                    figma_url IS NULL
                    OR (length(figma_url) <= 2000 AND figma_url ~* '^https://(www\.)?figma\.com/.+')
                  ),
  approved_by     bigint REFERENCES users(id) ON DELETE SET NULL,
  approved_at     timestamptz,
  updated_by      bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dev_task_design_no_self_link CHECK (design_task_id IS NULL OR design_task_id <> record_id)
);

COMMENT ON TABLE dev_task_design IS
  'Привязка задачи разработки к задаче дизайна («ждёт макет»), кадру Figma и согласованию макета (GitLab #430)';

CREATE INDEX IF NOT EXISTS idx_dev_task_design_design_task
  ON dev_task_design (account_id, design_task_id)
  WHERE design_task_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_record_links_waits_design
  ON record_links (from_id, to_id)
  WHERE kind = 'waits_design';

CREATE TABLE IF NOT EXISTS dev_task_doc_reminders (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  record_id     bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  wiki_page_id  bigint REFERENCES dev_wiki_pages(id) ON DELETE SET NULL,
  title         text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  updated       boolean NOT NULL DEFAULT false,
  updated_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at    timestamptz,
  created_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE dev_task_doc_reminders IS
  'Страницы вики, которые задача напоминает обновить; агрегируется на карточке релиза (GitLab #434)';

CREATE UNIQUE INDEX IF NOT EXISTS uq_dev_task_doc_reminders_wiki
  ON dev_task_doc_reminders (account_id, record_id, wiki_page_id)
  WHERE wiki_page_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_task_doc_reminders_record
  ON dev_task_doc_reminders (account_id, record_id);

CREATE INDEX IF NOT EXISTS idx_dev_task_doc_reminders_wiki
  ON dev_task_doc_reminders (account_id, wiki_page_id)
  WHERE wiki_page_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS dev_repo_doc_mounts (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id       bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id       bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  repo_url         text   NOT NULL CHECK (length(btrim(repo_url)) BETWEEN 1 AND 1000),
  branch           text   NOT NULL DEFAULT 'main' CHECK (length(btrim(branch)) BETWEEN 1 AND 250),
  docs_path        text   NOT NULL DEFAULT 'docs' CHECK (length(btrim(docs_path)) BETWEEN 1 AND 500),
  last_synced_sha  text,
  last_synced_at   timestamptz,
  created_by       bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, project_id, repo_url, branch, docs_path)
);

COMMENT ON TABLE dev_repo_doc_mounts IS
  'Подключение папки документации из Git-репозитория в вики проекта (только чтение, GitLab #435)';

CREATE INDEX IF NOT EXISTS idx_dev_repo_doc_mounts_project
  ON dev_repo_doc_mounts (account_id, project_id, id);

CREATE TABLE IF NOT EXISTS dev_repo_doc_files (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mount_id    bigint NOT NULL REFERENCES dev_repo_doc_mounts(id) ON DELETE CASCADE,
  file_path   text   NOT NULL CHECK (length(btrim(file_path)) BETWEEN 1 AND 1000),
  title       text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  content_md  text   NOT NULL DEFAULT '',
  blob_url    text   NOT NULL CHECK (length(btrim(blob_url)) BETWEEN 1 AND 2000),
  commit_sha  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mount_id, file_path)
);

COMMENT ON TABLE dev_repo_doc_files IS
  'Синхронизированные Markdown-документы из репозитория с прямой ссылкой на исходник (GitLab #435)';

CREATE INDEX IF NOT EXISTS idx_dev_repo_doc_files_mount
  ON dev_repo_doc_files (account_id, mount_id, file_path);

DO $$
DECLARE
  t text;
  seq_table text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'dev_task_design',
    'dev_task_doc_reminders',
    'dev_repo_doc_mounts',
    'dev_repo_doc_files'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)',
      t
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    FOREACH seq_table IN ARRAY ARRAY[
      'dev_task_doc_reminders',
      'dev_repo_doc_mounts',
      'dev_repo_doc_files'
    ] LOOP
      seq_name := pg_get_serial_sequence(seq_table, 'id');
      IF seq_name IS NOT NULL THEN
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
      END IF;
    END LOOP;
  END IF;
END $$;

-- section: 0358_dev_meeting_outcomes
CREATE TABLE IF NOT EXISTS meeting_agenda_items (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id        bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  meeting_record_id bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  domain            text   NOT NULL DEFAULT 'project'
                      CHECK (domain IN ('project', 'sales', 'support')),
  project_id        bigint REFERENCES records(id) ON DELETE SET NULL,
  title             text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  notes             text   NOT NULL DEFAULT '' CHECK (length(notes) <= 10000),
  position          integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE meeting_agenda_items IS
  'Пункты повестки совещания по направлениям (project / sales / support) и проектам (GitLab #436)';

CREATE INDEX IF NOT EXISTS idx_meeting_agenda_items_meeting
  ON meeting_agenda_items (account_id, meeting_record_id, domain, position, id);

CREATE INDEX IF NOT EXISTS idx_meeting_agenda_items_project
  ON meeting_agenda_items (account_id, project_id, created_at DESC)
  WHERE project_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS meeting_outcomes (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  meeting_record_id   bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  agenda_item_id      bigint REFERENCES meeting_agenda_items(id) ON DELETE SET NULL,
  kind                text   NOT NULL CHECK (kind IN ('action_item', 'decision')),
  project_id          bigint REFERENCES records(id) ON DELETE SET NULL,
  title               text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  assignee_id         bigint REFERENCES users(id) ON DELETE SET NULL,
  due_at              timestamptz,
  created_record_id   bigint REFERENCES records(id) ON DELETE SET NULL,
  created_decision_id bigint REFERENCES dev_decisions(id) ON DELETE SET NULL,
  created_by          bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE meeting_outcomes IS
  'Решения и поручения совещания с идемпотентным переносом в задачу или журнал решений ADR (GitLab #436)';

CREATE INDEX IF NOT EXISTS idx_meeting_outcomes_meeting
  ON meeting_outcomes (account_id, meeting_record_id, id);

CREATE INDEX IF NOT EXISTS idx_meeting_outcomes_project
  ON meeting_outcomes (account_id, project_id, created_at DESC)
  WHERE project_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_meeting_outcomes_agenda
  ON meeting_outcomes (account_id, agenda_item_id)
  WHERE agenda_item_id IS NOT NULL;

DO $$
DECLARE
  t text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY['meeting_agenda_items', 'meeting_outcomes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      seq_name := pg_get_serial_sequence(t, 'id');
      IF seq_name IS NOT NULL THEN
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
      END IF;
    END IF;
  END LOOP;
END $$;

-- section: 0359_kb_acknowledgements_feedback
CREATE TABLE IF NOT EXISTS kb_ack_requests (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id       bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  page_id          bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  revision_version integer NOT NULL DEFAULT 1 CHECK (revision_version > 0),
  requested_by     bigint REFERENCES users(id) ON DELETE SET NULL,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  note             text NOT NULL DEFAULT '' CHECK (length(note) <= 2000)
);

COMMENT ON TABLE kb_ack_requests IS
  'Запросы подтверждения ознакомления со статьёй базы знаний по версиям (GitLab #438)';

CREATE INDEX IF NOT EXISTS idx_kb_ack_requests_page
  ON kb_ack_requests (account_id, page_id, revision_version DESC, id DESC);

CREATE TABLE IF NOT EXISTS kb_ack_receipts (
  account_id      bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  request_id      bigint NOT NULL REFERENCES kb_ack_requests(id) ON DELETE CASCADE,
  user_id         bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  acknowledged_at timestamptz,
  PRIMARY KEY (request_id, user_id)
);

COMMENT ON TABLE kb_ack_receipts IS
  'Статус ознакомления сотрудников по запросам kb_ack_requests (GitLab #438)';

CREATE INDEX IF NOT EXISTS idx_kb_ack_receipts_user
  ON kb_ack_receipts (account_id, user_id, acknowledged_at);

CREATE TABLE IF NOT EXISTS kb_onboarding_packs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role_key   text   NOT NULL CHECK (length(btrim(role_key)) BETWEEN 1 AND 80),
  title      text   NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  page_ids   jsonb  NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(page_ids) = 'array'),
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE kb_onboarding_packs IS
  'Ролевые наборы статей базы знаний для адаптации новичков (GitLab #438)';

CREATE INDEX IF NOT EXISTS idx_kb_onboarding_packs_role
  ON kb_onboarding_packs (account_id, role_key, id);

CREATE TABLE IF NOT EXISTS kb_article_feedback (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  page_id     bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        text   NOT NULL CHECK (kind IN ('helpful', 'outdated')),
  comment     text   NOT NULL DEFAULT '' CHECK (length(comment) <= 2000),
  status      text   NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_by bigint REFERENCES users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE kb_article_feedback IS
  'Обратная связь читателей по статьям базы знаний: «Помогло» и «Устарело» (GitLab #439)';

CREATE INDEX IF NOT EXISTS idx_kb_article_feedback_page
  ON kb_article_feedback (account_id, page_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_kb_article_feedback_open_outdated
  ON kb_article_feedback (account_id, status, kind, created_at DESC);

DO $$
DECLARE
  t text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'kb_ack_requests',
    'kb_ack_receipts',
    'kb_onboarding_packs',
    'kb_article_feedback'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      IF t <> 'kb_ack_receipts' THEN
        seq_name := pg_get_serial_sequence(t, 'id');
        IF seq_name IS NOT NULL THEN
          EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
        END IF;
      END IF;
    END IF;
  END LOOP;
END $$;

-- section: 0360_default_status_transitions
DO $$
DECLARE
  ot record;
BEGIN
  FOR ot IN
    SELECT t.id, t.account_id, t.key, t.status_set_id
      FROM object_types t
      JOIN status_sets ss ON ss.id = t.status_set_id AND ss.account_id = t.account_id
     WHERE t.key IN ('task', 'contract', 'ticket')
       AND t.status_set_id IS NOT NULL
  LOOP
    IF EXISTS (SELECT 1 FROM status_transitions WHERE status_set_id = ot.status_set_id) THEN
      CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM object_types WHERE status_set_id = ot.status_set_id AND id <> ot.id) THEN
      CONTINUE;
    END IF;

    IF ot.key = 'task' THEN
      INSERT INTO status_transitions (status_set_id, from_status_id, to_status_id)
      SELECT ot.status_set_id, fs.id, ts.id
        FROM (VALUES
          ('new', 'in_progress'), ('new', 'review'), ('new', 'done'), ('new', 'cancelled'),
          ('in_progress', 'new'), ('in_progress', 'review'), ('in_progress', 'done'), ('in_progress', 'cancelled'),
          ('review', 'in_progress'), ('review', 'done'), ('review', 'cancelled'), ('review', 'new'),
          ('done', 'in_progress'), ('done', 'new'), ('done', 'review'),
          ('cancelled', 'new'), ('cancelled', 'in_progress')
        ) AS pairs(from_key, to_key)
        JOIN statuses fs ON fs.status_set_id = ot.status_set_id AND fs.key = pairs.from_key
        JOIN statuses ts ON ts.status_set_id = ot.status_set_id AND ts.key = pairs.to_key
      ON CONFLICT (status_set_id, from_status_id, to_status_id) DO NOTHING;
    ELSIF ot.key = 'contract' THEN
      INSERT INTO status_transitions (status_set_id, from_status_id, to_status_id)
      SELECT ot.status_set_id, fs.id, ts.id
        FROM (VALUES
          ('draft', 'creating'), ('draft', 'signing'), ('draft', 'active'),
          ('creating', 'draft'), ('creating', 'signing'), ('creating', 'active'),
          ('signing', 'draft'), ('signing', 'creating'), ('signing', 'tzi'), ('signing', 'uc'), ('signing', 'active'),
          ('tzi', 'signing'), ('tzi', 'uc'), ('tzi', 'active'),
          ('uc', 'signing'), ('uc', 'tzi'), ('uc', 'active'),
          ('active', 'signing'), ('active', 'expired'), ('active', 'finished'),
          ('expired', 'active'), ('expired', 'finished'),
          ('finished', 'active')
        ) AS pairs(from_key, to_key)
        JOIN statuses fs ON fs.status_set_id = ot.status_set_id AND fs.key = pairs.from_key
        JOIN statuses ts ON ts.status_set_id = ot.status_set_id AND ts.key = pairs.to_key
      ON CONFLICT (status_set_id, from_status_id, to_status_id) DO NOTHING;
    ELSIF ot.key = 'ticket' THEN
      INSERT INTO status_transitions (status_set_id, from_status_id, to_status_id)
      SELECT ot.status_set_id, fs.id, ts.id
        FROM (VALUES
          ('new', 'in_progress'), ('new', 'waiting'), ('new', 'resolved'),
          ('in_progress', 'new'), ('in_progress', 'waiting'), ('in_progress', 'resolved'), ('in_progress', 'closed'),
          ('waiting', 'in_progress'), ('waiting', 'resolved'), ('waiting', 'closed'),
          ('resolved', 'in_progress'), ('resolved', 'closed'),
          ('closed', 'in_progress'), ('closed', 'new')
        ) AS pairs(from_key, to_key)
        JOIN statuses fs ON fs.status_set_id = ot.status_set_id AND fs.key = pairs.from_key
        JOIN statuses ts ON ts.status_set_id = ot.status_set_id AND ts.key = pairs.to_key
      ON CONFLICT (status_set_id, from_status_id, to_status_id) DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- section: 0361_kb_ticket_usage_and_search_log
CREATE TABLE IF NOT EXISTS kb_ticket_article_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ticket_id  bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  page_id    bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  user_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  action     text   NOT NULL CHECK (action IN ('open', 'insert_link', 'insert_quote')),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE kb_ticket_article_events IS
  'Учёт использования статей базы знаний из обращений: open, insert_link, insert_quote (GitLab #308)';

CREATE INDEX IF NOT EXISTS idx_kb_ticket_article_events_ticket
  ON kb_ticket_article_events (account_id, ticket_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_kb_ticket_article_events_page
  ON kb_ticket_article_events (account_id, page_id, action, created_at DESC);

CREATE TABLE IF NOT EXISTS kb_search_misses (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  space      text   NOT NULL DEFAULT 'helpdesk' CHECK (space IN ('wiki', 'helpdesk', 'all')),
  source     text   NOT NULL DEFAULT 'kb' CHECK (source IN ('kb', 'ticket_drawer', 'ticket_suggest', 'ai', 'mcp')),
  query      text   NOT NULL CHECK (length(btrim(query)) BETWEEN 1 AND 300),
  ticket_id  bigint REFERENCES records(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE kb_search_misses IS
  'Поисковые запросы по базе знаний без результатов для аналитики пробелов БЗ (GitLab #308)';

CREATE INDEX IF NOT EXISTS idx_kb_search_misses_space_time
  ON kb_search_misses (account_id, space, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_kb_search_misses_query
  ON kb_search_misses (account_id, lower(btrim(query)), created_at DESC);

CREATE TABLE IF NOT EXISTS kb_article_requests (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id       bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ticket_id        bigint REFERENCES records(id) ON DELETE SET NULL,
  user_id          bigint REFERENCES users(id) ON DELETE SET NULL,
  space            text   NOT NULL DEFAULT 'helpdesk' CHECK (space IN ('wiki', 'helpdesk')),
  topic            text   NOT NULL CHECK (length(btrim(topic)) BETWEEN 1 AND 300),
  details          text   NOT NULL DEFAULT '' CHECK (length(details) <= 2000),
  status           text   NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  resolved_page_id bigint REFERENCES dev_wiki_pages(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE kb_article_requests IS
  'Запросы сотрудников на создание отсутствующих статей базы знаний (GitLab #308)';

CREATE INDEX IF NOT EXISTS idx_kb_article_requests_status
  ON kb_article_requests (account_id, status, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_kb_article_requests_ticket
  ON kb_article_requests (account_id, ticket_id)
  WHERE ticket_id IS NOT NULL;

DO $$
DECLARE
  t text;
  seq_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'kb_ticket_article_events',
    'kb_search_misses',
    'kb_article_requests'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS account_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY account_isolation ON %I
         USING (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)
         WITH CHECK (account_id = NULLIF(current_setting(''app.current_account'', true), '''')::bigint)', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO avateam_app', t);
      seq_name := pg_get_serial_sequence(t, 'id');
      IF seq_name IS NOT NULL THEN
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
      END IF;
    END IF;
  END LOOP;
END $$;

-- section: 0362_wiki_templates_freshness_health
ALTER TABLE dev_wiki_pages
  ADD COLUMN IF NOT EXISTS project_id            bigint REFERENCES records(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_template           boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS owner_id              bigint REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS freshness_status      text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS verified_at           timestamptz,
  ADD COLUMN IF NOT EXISTS review_due_at         timestamptz,
  ADD COLUMN IF NOT EXISTS review_interval_days  integer,
  ADD COLUMN IF NOT EXISTS freshness_reminded_at timestamptz,
  ADD COLUMN IF NOT EXISTS view_count            integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_viewed_at        timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'dev_wiki_pages'::regclass
       AND conname = 'dev_wiki_pages_freshness_status_check'
  ) THEN
    ALTER TABLE dev_wiki_pages
      ADD CONSTRAINT dev_wiki_pages_freshness_status_check
      CHECK (freshness_status IN ('unverified', 'verified', 'review_due', 'stale'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'dev_wiki_pages'::regclass
       AND conname = 'dev_wiki_pages_review_interval_days_check'
  ) THEN
    ALTER TABLE dev_wiki_pages
      ADD CONSTRAINT dev_wiki_pages_review_interval_days_check
      CHECK (review_interval_days IS NULL OR review_interval_days BETWEEN 7 AND 730);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'dev_wiki_pages'::regclass
       AND conname = 'dev_wiki_pages_view_count_check'
  ) THEN
    ALTER TABLE dev_wiki_pages
      ADD CONSTRAINT dev_wiki_pages_view_count_check
      CHECK (view_count >= 0);
  END IF;
END $$;

COMMENT ON COLUMN dev_wiki_pages.is_template IS
  'Признак шаблона вики (GitLab #309): позволяет создавать новые статьи из шаблона';
COMMENT ON COLUMN dev_wiki_pages.owner_id IS
  'Владелец статьи базы знаний, отвечающий за её актуальность (GitLab #309)';
COMMENT ON COLUMN dev_wiki_pages.freshness_status IS
  'Статус актуальности статьи: unverified | verified | review_due | stale (GitLab #309)';
COMMENT ON COLUMN dev_wiki_pages.verified_at IS
  'Дата и время последнего подтверждения актуальности статьи';
COMMENT ON COLUMN dev_wiki_pages.review_due_at IS
  'Плановый срок следующей проверки актуальности статьи';
COMMENT ON COLUMN dev_wiki_pages.review_interval_days IS
  'Периодичность пересмотра статьи в днях (от 7 до 730)';
COMMENT ON COLUMN dev_wiki_pages.freshness_reminded_at IS
  'Время последнего фонового напоминания владельцу о проверке актуальности';
COMMENT ON COLUMN dev_wiki_pages.view_count IS
  'Счётчик просмотров статьи для панели «Здоровье базы»';
COMMENT ON COLUMN dev_wiki_pages.last_viewed_at IS
  'Время последнего просмотра статьи';

CREATE INDEX IF NOT EXISTS idx_dev_wiki_pages_project
  ON dev_wiki_pages (account_id, project_id)
  WHERE project_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_pages_templates
  ON dev_wiki_pages (account_id, space, position, id)
  WHERE is_template AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_pages_owner
  ON dev_wiki_pages (account_id, owner_id)
  WHERE owner_id IS NOT NULL AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_dev_wiki_pages_freshness_due
  ON dev_wiki_pages (account_id, review_due_at, freshness_status)
  WHERE review_due_at IS NOT NULL AND archived_at IS NULL;

CREATE TABLE IF NOT EXISTS dev_wiki_project_migration_log (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id          bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  batch_id            text   NOT NULL CHECK (length(btrim(batch_id)) BETWEEN 1 AND 80),
  root_folder_id      bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  page_id             bigint NOT NULL REFERENCES dev_wiki_pages(id) ON DELETE CASCADE,
  previous_project_id bigint REFERENCES records(id) ON DELETE SET NULL,
  new_project_id      bigint NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  applied_by          bigint REFERENCES users(id) ON DELETE SET NULL,
  applied_at          timestamptz NOT NULL DEFAULT now(),
  rolled_back_at      timestamptz,
  rolled_back_by      bigint REFERENCES users(id) ON DELETE SET NULL
);

COMMENT ON TABLE dev_wiki_project_migration_log IS
  'Журнал переноса корневых папок вики в проекты с прежним project_id для отката одной командой (GitLab #309)';

CREATE INDEX IF NOT EXISTS idx_dev_wiki_project_migration_log_batch
  ON dev_wiki_project_migration_log (account_id, batch_id, id);

CREATE INDEX IF NOT EXISTS idx_dev_wiki_project_migration_log_page
  ON dev_wiki_project_migration_log (account_id, page_id, applied_at DESC);

ALTER TABLE dev_wiki_project_migration_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_wiki_project_migration_log FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_isolation ON dev_wiki_project_migration_log;
CREATE POLICY account_isolation ON dev_wiki_project_migration_log
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$
DECLARE
  seq_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON dev_wiki_project_migration_log TO avateam_app;
    seq_name := pg_get_serial_sequence('dev_wiki_project_migration_log', 'id');
    IF seq_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO avateam_app', seq_name);
    END IF;
  END IF;
END $$;

-- section: 0363_bug_capture_tokens_and_video
CREATE TABLE IF NOT EXISTS bug_capture_tokens (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id         bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id            bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  token_hash         text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  token_prefix       text NOT NULL CHECK (length(token_prefix) BETWEEN 6 AND 24),
  allowed_origins    text[] NOT NULL DEFAULT '{}',
  default_project_id bigint REFERENCES records(id) ON DELETE SET NULL,
  last_used_at       timestamptz,
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE bug_capture_tokens IS
  'Персональные токены для отправки багрепортов с внешних веб-стендов и расширения браузера (GitLab #349)';

CREATE INDEX IF NOT EXISTS idx_bug_capture_tokens_account_user
  ON bug_capture_tokens (account_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bug_capture_tokens_active_hash
  ON bug_capture_tokens (token_hash)
  WHERE revoked_at IS NULL;

DO $$
DECLARE
  seq_name text;
BEGIN
  ALTER TABLE bug_capture_tokens ENABLE ROW LEVEL SECURITY;
  ALTER TABLE bug_capture_tokens FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS account_isolation ON bug_capture_tokens;
  CREATE POLICY account_isolation ON bug_capture_tokens
    USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
    WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON bug_capture_tokens TO avateam_app;
    seq_name := pg_get_serial_sequence('bug_capture_tokens', 'id');
    IF seq_name IS NOT NULL THEN
      GRANT USAGE, SELECT ON SEQUENCE bug_capture_tokens_id_seq TO avateam_app;
    END IF;
  END IF;
END $$;

-- section: 0364_mcp_access_policy
CREATE TABLE IF NOT EXISTS mcp_access_policy (
  account_id bigint PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  mode text NOT NULL DEFAULT 'selected' CHECK (mode IN ('off','selected','all')),
  user_ids bigint[] NOT NULL DEFAULT '{}',
  team_ids bigint[] NOT NULL DEFAULT '{}',
  denied_user_ids bigint[] NOT NULL DEFAULT '{}',
  allowed_tools text[],
  blocked_categories text[] NOT NULL DEFAULT '{}'
);

INSERT INTO mcp_access_policy (account_id, user_ids)
SELECT u.account_id, array_agg(u.id ORDER BY u.id)
  FROM users u
 WHERE (u.role = 'member' OR (u.role = 'admin' AND u.permission_role_id IS NOT NULL))
   AND u.is_staff AND u.type = 'user' AND u.status = 'active'
   AND EXISTS (SELECT 1 FROM api_keys k
                WHERE k.account_id = u.account_id AND k.user_id = u.id AND k.expires_at > now())
 GROUP BY u.account_id
ON CONFLICT (account_id) DO NOTHING;

ALTER TABLE mcp_access_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_access_policy FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON mcp_access_policy;
CREATE POLICY account_isolation ON mcp_access_policy
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE ON mcp_access_policy TO avateam_app;
  END IF;
END $$;

-- section: 0366_mail_brand_generic_keys
ALTER TABLE email_messages DROP CONSTRAINT IF EXISTS email_messages_brand_check;
ALTER TABLE email_messages ADD CONSTRAINT email_messages_brand_check
  CHECK (brand IS NULL OR brand ~ '^[a-z0-9][a-z0-9_-]{0,31}$');

-- section: 0367_mcp_code_skills
CREATE TABLE IF NOT EXISTS mcp_code_skills (
  id bigserial PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '',
  code text NOT NULL CHECK (octet_length(code) BETWEEN 1 AND 32768),
  input_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  mode text NOT NULL DEFAULT 'read_only' CHECK (mode IN ('read_only', 'read_write')),
  required_tools text[] NOT NULL DEFAULT '{}',
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_by bigint REFERENCES users(id) ON DELETE SET NULL,
  run_count integer NOT NULL DEFAULT 0 CHECK (run_count >= 0),
  last_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_mcp_code_skills_account_updated
  ON mcp_code_skills (account_id, updated_at DESC);

ALTER TABLE mcp_code_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_code_skills FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_isolation ON mcp_code_skills;
CREATE POLICY account_isolation ON mcp_code_skills
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_code_skills TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE mcp_code_skills_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0368_user_locale
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS locale TEXT CHECK (locale IS NULL OR locale IN ('ru', 'en'));

COMMENT ON COLUMN users.locale IS
  'Preferred UI/API locale (ru | en); NULL inherits the server/edition default.';

-- section: 0369_bug_capture_security
ALTER TABLE bug_capture_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz;
UPDATE bug_capture_tokens
   SET expires_at = created_at + interval '2160 hours'
 WHERE expires_at IS NULL;
ALTER TABLE bug_capture_tokens
  ALTER COLUMN expires_at SET DEFAULT (now() + interval '2160 hours'),
  ALTER COLUMN expires_at SET NOT NULL;

CREATE TABLE IF NOT EXISTS bug_capture_admissions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id  bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_id    bigint NOT NULL REFERENCES bug_capture_tokens(id) ON DELETE CASCADE,
  ip_hash     text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  admitted_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_bug_capture_admissions_window
  ON bug_capture_admissions (account_id, admitted_at);

ALTER TABLE bug_capture_admissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE bug_capture_admissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON bug_capture_admissions;
CREATE POLICY account_isolation ON bug_capture_admissions
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, DELETE ON bug_capture_admissions TO avateam_app;
    GRANT USAGE ON SEQUENCE bug_capture_admissions_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0371_phone_key_strip_extension
CREATE OR REPLACE FUNCTION phone_key(raw text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
           WHEN k.d ~ '^8[0-9]{10}$' THEN '7' || substr(k.d, 2)
           WHEN k.d ~ '^9[0-9]{9}$' THEN '7' || k.d
           ELSE k.d
         END
    FROM (
      SELECT regexp_replace(
        regexp_replace(
          COALESCE(raw, ''),
          '(^|[^A-Za-zА-Яа-яЁё])((([Дд][Оо][Бб]([Аа][Вв][Оо][Чч][Нн][Ыы][Йй])?|[Дд][Оо][Пп]([Оо][Лл][Нн][Ии][Тт][Ее][Лл][Ьь][Нн][Ыы][Йй])?|[Вв][Нн]([Уу][Тт][Рр]([Ее][Нн][Нн][Ии][Йй])?)?|[Ee][Xx][Tt]([Ee][Nn][Ss][Ii][Oo][Nn])?)\.?)|[Xx]\.?|#)[[:space:]:=#.(-]*[0-9].*$',
          '\1'
        ),
        '[^0-9]', '', 'g'
      ) AS d
    ) k
   WHERE length(k.d) >= 10
$$;

-- section: 0372_record_actions_email_external_id_idx
CREATE INDEX IF NOT EXISTS idx_record_actions_email_external_id
  ON record_actions (lower(btrim(external_id)))
  WHERE channel = 'email' AND direction = 'in' AND external_id IS NOT NULL;

-- section: 0373_ai_providers
CREATE TABLE IF NOT EXISTS ai_providers (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind TEXT NOT NULL CHECK (kind IN ('yar', 'pantheon', 'openai-compatible', 'openai', 'anthropic')),
  base_url TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  key_encrypted TEXT NOT NULL DEFAULT '',
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_external BOOLEAN NOT NULL DEFAULT false,
  enabled BOOLEAN NOT NULL DEFAULT true,
  is_default BOOLEAN NOT NULL DEFAULT false,
  from_env BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ai_providers_one_default
  ON ai_providers (account_id) WHERE is_default;

CREATE TABLE IF NOT EXISTS ai_provider_env_imports (
  account_id BIGINT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  provider_id BIGINT
);

ALTER TABLE ai_agents ADD COLUMN IF NOT EXISTS ai_provider_id BIGINT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_agents_ai_provider_account_fk') THEN
    ALTER TABLE ai_agents ADD CONSTRAINT ai_agents_ai_provider_account_fk
      FOREIGN KEY (account_id, ai_provider_id) REFERENCES ai_providers (account_id, id)
      ON DELETE SET NULL (ai_provider_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ai_agents_ai_provider_idx ON ai_agents (ai_provider_id) WHERE ai_provider_id IS NOT NULL;

ALTER TABLE ai_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_providers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON ai_providers;
CREATE POLICY account_isolation ON ai_providers
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

ALTER TABLE ai_provider_env_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_provider_env_imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON ai_provider_env_imports;
CREATE POLICY account_isolation ON ai_provider_env_imports
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ai_providers, ai_provider_env_imports TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE ai_providers_id_seq TO avateam_app;
  END IF;
END $$;

COMMENT ON TABLE ai_providers IS 'Реестр провайдеров ИИ аккаунта (#784). Ключ хранится зашифрованным и наружу не отдаётся.';

-- section: 0374_ai_action_proposals
CREATE TABLE IF NOT EXISTS ai_action_proposals (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id BIGINT REFERENCES ai_chats(id) ON DELETE SET NULL,
  message_id BIGINT REFERENCES ai_chat_messages(id) ON DELETE SET NULL,
  action_index INTEGER,
  tool TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 120),
  args JSONB NOT NULL DEFAULT '{}'::jsonb,
  args_hash TEXT NOT NULL,
  preview JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed', 'confirmed', 'rejected', 'expired', 'failed')),
  expires_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_action_proposals_owner_idx
  ON ai_action_proposals (account_id, user_id, status, expires_at);
CREATE INDEX IF NOT EXISTS ai_action_proposals_message_idx
  ON ai_action_proposals (message_id) WHERE message_id IS NOT NULL;

ALTER TABLE ai_action_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_action_proposals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON ai_action_proposals;
CREATE POLICY account_isolation ON ai_action_proposals
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ai_action_proposals TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE ai_action_proposals_id_seq TO avateam_app;
  END IF;
END $$;

COMMENT ON TABLE ai_action_proposals IS 'Предложения изменений ИИ-ассистента (#787): исполняются только по id, один раз.';

-- section: 0375_mcp_action_log_assistant
ALTER TABLE mcp_action_log ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE mcp_action_log ADD COLUMN IF NOT EXISTS ai_agent_id BIGINT;
ALTER TABLE mcp_action_log ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE mcp_action_log ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE mcp_action_log ADD COLUMN IF NOT EXISTS proposal_id BIGINT;
ALTER TABLE mcp_action_log ADD COLUMN IF NOT EXISTS decision TEXT;

ALTER TABLE mcp_action_log DROP CONSTRAINT IF EXISTS mcp_action_log_decision_check;
ALTER TABLE mcp_action_log ADD CONSTRAINT mcp_action_log_decision_check
  CHECK (decision IS NULL OR decision IN ('proposed', 'confirmed', 'rejected', 'failed'));

COMMENT ON COLUMN mcp_action_log.source IS 'Источник вызова: assistant или NULL для MCP-ключей (#788)';

ALTER TABLE ai_action_proposals ADD COLUMN IF NOT EXISTS ai_agent_id BIGINT;
ALTER TABLE ai_action_proposals ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE ai_action_proposals ADD COLUMN IF NOT EXISTS model TEXT;

-- section: 0376_ai_traces
CREATE TABLE IF NOT EXISTS ai_traces (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chat_id BIGINT REFERENCES ai_chats(id) ON DELETE SET NULL,
  message_id BIGINT REFERENCES ai_chat_messages(id) ON DELETE SET NULL,
  prompt TEXT NOT NULL DEFAULT '',
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  tool_trace JSONB NOT NULL DEFAULT '[]'::jsonb,
  answer TEXT NOT NULL DEFAULT '',
  proposals JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider TEXT,
  model TEXT,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  feedback_rating TEXT CHECK (feedback_rating IS NULL OR feedback_rating IN ('up', 'down')),
  feedback_reason TEXT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '90 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_traces_owner_idx ON ai_traces (account_id, user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ai_traces_message_idx ON ai_traces (message_id) WHERE message_id IS NOT NULL;

ALTER TABLE ai_traces ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_traces FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS account_isolation ON ai_traces;
CREATE POLICY account_isolation ON ai_traces
  USING (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint)
  WITH CHECK (account_id = NULLIF(current_setting('app.current_account', true), '')::bigint);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ai_traces TO avateam_app;
    GRANT USAGE, SELECT ON SEQUENCE ai_traces_id_seq TO avateam_app;
  END IF;
END $$;

-- section: 0377_record_pages_plain_fts
CREATE INDEX IF NOT EXISTS record_pages_plain_fts_idx
  ON record_pages USING gin (to_tsvector('russian', coalesce(plain, '')));
