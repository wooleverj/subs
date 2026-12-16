-- Fresh PostgreSQL schema for Subs on Neon.
-- Run with psql against the new Neon database. This intentionally starts empty.

CREATE SCHEMA IF NOT EXISTS dbo;

CREATE TABLE IF NOT EXISTS dbo.teams (
  id uuid PRIMARY KEY,
  name varchar(200) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  default_lineup_template_json jsonb,
  default_lineup_priority varchar(20)
    CHECK (default_lineup_priority IS NULL OR default_lineup_priority IN ('BALANCED', 'EQUAL_TIME', 'TEMPLATE'))
);

CREATE TABLE IF NOT EXISTS dbo.players (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES dbo.teams(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  number smallint CHECK (number IS NULL OR number BETWEEN 0 AND 99),
  is_archived boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  position varchar(1) CHECK (position IS NULL OR position IN ('G', 'F', 'C'))
);
CREATE INDEX IF NOT EXISTS ix_players_team_id ON dbo.players(team_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_players_team_name_ci ON dbo.players(team_id, lower(name));

CREATE TABLE IF NOT EXISTS dbo.games (
  id uuid PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES dbo.teams(id) ON DELETE CASCADE,
  name varchar(200) NOT NULL,
  active_player_ids_json jsonb NOT NULL,
  injured_player_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  structure varchar(20) NOT NULL CHECK (structure IN ('HALVES', 'QUARTERS')),
  duration_minutes integer NOT NULL,
  substitution_interval_minutes integer NOT NULL,
  max_consecutive_shifts integer NOT NULL DEFAULT 2,
  status varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ACTIVE', 'COMPLETED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  lineup_template_json jsonb,
  lineup_priority varchar(20)
    CHECK (lineup_priority IS NULL OR lineup_priority IN ('BALANCED', 'EQUAL_TIME', 'TEMPLATE'))
);
CREATE INDEX IF NOT EXISTS ix_games_team_id ON dbo.games(team_id);

CREATE TABLE IF NOT EXISTS dbo.segments (
  id uuid PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES dbo.games(id) ON DELETE CASCADE,
  number integer NOT NULL,
  label varchar(20) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'IN_PROGRESS', 'COMPLETED')),
  CONSTRAINT uq_segments_game_number UNIQUE (game_id, number)
);
CREATE INDEX IF NOT EXISTS ix_segments_game_id ON dbo.segments(game_id);

CREATE TABLE IF NOT EXISTS dbo.shifts (
  id uuid PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES dbo.games(id),
  segment_id uuid NOT NULL REFERENCES dbo.segments(id) ON DELETE CASCADE,
  start_minute integer NOT NULL,
  end_minute integer NOT NULL,
  lineup_json jsonb NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'CURRENT', 'COMPLETED')),
  CHECK (end_minute >= start_minute),
  CONSTRAINT uq_shifts_segment_start UNIQUE (segment_id, start_minute)
);
CREATE INDEX IF NOT EXISTS ix_shifts_game_id ON dbo.shifts(game_id);

CREATE TABLE IF NOT EXISTS dbo.shift_splits (
  id uuid PRIMARY KEY,
  shift_id uuid NOT NULL REFERENCES dbo.shifts(id) ON DELETE CASCADE,
  minute numeric(6,2) NOT NULL,
  player_out_id uuid NOT NULL,
  player_in_id uuid NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_shift_splits_shift_id ON dbo.shift_splits(shift_id);

-- Authentication is deliberately separate from application permissions.
CREATE TABLE IF NOT EXISTS public.approved_users (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approved_users_email_unique UNIQUE (email),
  CONSTRAINT approved_users_email_lowercase CHECK (email = lower(trim(email)))
);

CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY,
  google_sub text NOT NULL UNIQUE,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_sessions_user_id ON public.sessions(user_id);
CREATE INDEX IF NOT EXISTS ix_sessions_expires_at ON public.sessions(expires_at);
