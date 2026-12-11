-- 002_positions_history.sql
-- Adds player positions, team lineup defaults, and game lineup/template history.

-- Players gain an optional position; NULL means flex (eligible for any slot).
IF COL_LENGTH(N'dbo.Players', N'Position') IS NULL
BEGIN
  ALTER TABLE dbo.Players ADD Position NVARCHAR(1) NULL;
  -- The batch is compiled before the column exists, so the constraint must be
  -- added through dynamic SQL to defer name resolution to execution time.
  EXEC(N'ALTER TABLE dbo.Players ADD CONSTRAINT CK_Players_Position
    CHECK (Position IS NULL OR Position IN (N''G'', N''F'', N''C''));');
END;

-- Teams can carry default lineup settings that pre-fill Game Setup.
IF COL_LENGTH(N'dbo.Teams', N'DefaultLineupTemplateJson') IS NULL
BEGIN
  ALTER TABLE dbo.Teams ADD DefaultLineupTemplateJson NVARCHAR(MAX) NULL;
END;

IF COL_LENGTH(N'dbo.Teams', N'DefaultLineupPriority') IS NULL
BEGIN
  ALTER TABLE dbo.Teams ADD DefaultLineupPriority NVARCHAR(20) NULL;
  EXEC(N'ALTER TABLE dbo.Teams ADD CONSTRAINT CK_Teams_DefaultLineupPriority
    CHECK (DefaultLineupPriority IS NULL OR DefaultLineupPriority IN (N''BALANCED'', N''EQUAL_TIME'', N''TEMPLATE''));');
END;

-- Games snapshot the template/priority at creation, and record real play times.
IF COL_LENGTH(N'dbo.Games', N'LineupTemplateJson') IS NULL
BEGIN
  ALTER TABLE dbo.Games ADD LineupTemplateJson NVARCHAR(MAX) NULL;
END;

IF COL_LENGTH(N'dbo.Games', N'LineupPriority') IS NULL
BEGIN
  ALTER TABLE dbo.Games ADD LineupPriority NVARCHAR(20) NULL;
  EXEC(N'ALTER TABLE dbo.Games ADD CONSTRAINT CK_Games_LineupPriority
    CHECK (LineupPriority IS NULL OR LineupPriority IN (N''BALANCED'', N''EQUAL_TIME'', N''TEMPLATE''));');
END;

IF COL_LENGTH(N'dbo.Games', N'StartedAt') IS NULL
BEGIN
  ALTER TABLE dbo.Games ADD StartedAt DATETIME2 NULL;
END;

IF COL_LENGTH(N'dbo.Games', N'CompletedAt') IS NULL
BEGIN
  ALTER TABLE dbo.Games ADD CompletedAt DATETIME2 NULL;
END;

-- A substitution happens at a half-minute (a shift's true midpoint), so the minute
-- must not be truncated to an integer or playtime stops adding up.
IF EXISTS (
  SELECT 1
  FROM sys.columns
  WHERE object_id = OBJECT_ID(N'dbo.ShiftSplits')
    AND name = N'Minute'
    AND system_type_id = TYPE_ID(N'int')
)
BEGIN
  ALTER TABLE dbo.ShiftSplits ALTER COLUMN Minute DECIMAL(6, 2) NOT NULL;
END;
