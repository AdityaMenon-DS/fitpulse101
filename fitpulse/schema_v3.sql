-- FitPulse release 4 (additive)

CREATE TABLE IF NOT EXISTS caffeine_logs (
    caffeine_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    log_date       TEXT NOT NULL,
    amount_mg      INTEGER NOT NULL CHECK (amount_mg BETWEEN 1 AND 1000),
    source         TEXT NOT NULL DEFAULT 'Caffeine',
    logged_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_caffeine_user_date ON caffeine_logs (user_id, log_date);
