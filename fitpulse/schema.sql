-- FitPulse database schema (SQLite)
-- Core tables follow the capstone brief; routines/routine_exercises support reusable presets.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    user_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT NOT NULL,
    email          TEXT NOT NULL UNIQUE,
    password_hash  TEXT NOT NULL,
    calorie_target INTEGER NOT NULL DEFAULT 2200,
    weight_unit    TEXT NOT NULL DEFAULT 'kg' CHECK (weight_unit IN ('kg','lb')),
    sleep_target_h REAL NOT NULL DEFAULT 8,
    weekly_goal    INTEGER NOT NULL DEFAULT 3,
    -- nutrition goal calculator inputs and resulting targets (all optional)
    sex            TEXT CHECK (sex IN ('male','female','other')),
    age            INTEGER,
    height_cm      REAL,
    weight_kg      REAL,
    activity       TEXT,
    diet_goal      TEXT CHECK (diet_goal IN ('cut','maintain','bulk')),
    protein_target INTEGER,
    carb_target    INTEGER,
    fat_target     INTEGER,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS exercises (
    exercise_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    exercise_name  TEXT NOT NULL,
    muscle_group   TEXT NOT NULL,
    equipment      TEXT NOT NULL,
    video_id       TEXT,                     -- YouTube demo video id (built-in exercises)
    user_id        INTEGER REFERENCES users(user_id) ON DELETE CASCADE, -- NULL = built-in
    shared         INTEGER NOT NULL DEFAULT 0,   -- 1 = custom exercise visible to everyone
    author_name    TEXT,
    created_at     TEXT,
    UNIQUE (exercise_name, user_id)
);

CREATE TABLE IF NOT EXISTS routines (
    routine_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    routine_name   TEXT NOT NULL,
    notes          TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS routine_exercises (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    routine_id     INTEGER NOT NULL REFERENCES routines(routine_id) ON DELETE CASCADE,
    exercise_id    INTEGER NOT NULL REFERENCES exercises(exercise_id) ON DELETE CASCADE,
    position       INTEGER NOT NULL DEFAULT 0,
    target_sets    INTEGER NOT NULL DEFAULT 3,
    target_reps    INTEGER NOT NULL DEFAULT 10
);

CREATE TABLE IF NOT EXISTS workout_sessions (
    session_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    session_date   TEXT NOT NULL,            -- YYYY-MM-DD
    routine_name   TEXT NOT NULL DEFAULT '',
    notes          TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS workout_sets (
    set_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id     INTEGER NOT NULL REFERENCES workout_sessions(session_id) ON DELETE CASCADE,
    exercise_id    INTEGER NOT NULL REFERENCES exercises(exercise_id),
    set_number     INTEGER NOT NULL,
    repetitions    INTEGER NOT NULL CHECK (repetitions > 0),
    weight         REAL NOT NULL DEFAULT 0 CHECK (weight >= 0)
);

CREATE TABLE IF NOT EXISTS food_items (
    food_id             INTEGER PRIMARY KEY AUTOINCREMENT,
    food_name           TEXT NOT NULL,
    cuisine             TEXT NOT NULL,
    serving_description TEXT NOT NULL,
    calories            REAL NOT NULL,
    protein             REAL,
    carbohydrates       REAL,
    fats                REAL,
    user_id             INTEGER REFERENCES users(user_id) ON DELETE CASCADE -- NULL = built-in, else custom food
);

CREATE TABLE IF NOT EXISTS food_logs (
    log_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    food_id        INTEGER NOT NULL REFERENCES food_items(food_id) ON DELETE CASCADE,
    log_date       TEXT NOT NULL,
    meal_type      TEXT NOT NULL CHECK (meal_type IN ('breakfast','mid_morning','lunch','snacks','dinner')),
    servings       REAL NOT NULL DEFAULT 1 CHECK (servings > 0)
);

CREATE TABLE IF NOT EXISTS sleep_logs (
    sleep_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    sleep_date     TEXT NOT NULL,            -- the morning you woke up
    bedtime        TEXT NOT NULL,            -- HH:MM
    wake_time      TEXT NOT NULL,            -- HH:MM
    duration_min   INTEGER NOT NULL,
    quality        INTEGER CHECK (quality BETWEEN 1 AND 5),
    notes          TEXT NOT NULL DEFAULT '',
    UNIQUE (user_id, sleep_date)
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_date ON workout_sessions(user_id, session_date);
CREATE INDEX IF NOT EXISTS idx_sets_session ON workout_sets(session_id);
CREATE INDEX IF NOT EXISTS idx_foodlogs_user_date ON food_logs(user_id, log_date);
CREATE INDEX IF NOT EXISTS idx_sleep_user_date ON sleep_logs(user_id, sleep_date);
CREATE INDEX IF NOT EXISTS idx_food_name ON food_items(food_name);
