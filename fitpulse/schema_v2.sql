-- FitPulse schema, release 2 (additive: only creates new tables, never touches existing data)

CREATE TABLE IF NOT EXISTS weight_logs (
    weight_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    log_date       TEXT NOT NULL,
    weight_kg      REAL NOT NULL CHECK (weight_kg BETWEEN 20 AND 400),
    note           TEXT NOT NULL DEFAULT '',
    UNIQUE (user_id, log_date)
);

CREATE TABLE IF NOT EXISTS water_logs (
    water_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    log_date       TEXT NOT NULL,
    amount_ml      INTEGER NOT NULL CHECK (amount_ml BETWEEN 1 AND 2000)
);

CREATE TABLE IF NOT EXISTS creatine_logs (
    creatine_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    log_date       TEXT NOT NULL,
    grams          REAL NOT NULL CHECK (grams BETWEEN 0 AND 30),
    UNIQUE (user_id, log_date)
);

CREATE TABLE IF NOT EXISTS food_reports (
    report_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    food_id        INTEGER NOT NULL REFERENCES food_items(food_id) ON DELETE CASCADE,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    reason         TEXT NOT NULL DEFAULT '',
    UNIQUE (food_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_weight_user_date ON weight_logs(user_id, log_date);
CREATE INDEX IF NOT EXISTS idx_water_user_date ON water_logs(user_id, log_date);
CREATE INDEX IF NOT EXISTS idx_creatine_user_date ON creatine_logs(user_id, log_date);

