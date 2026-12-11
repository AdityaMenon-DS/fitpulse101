"""FitPulse backend: Flask + SQLite.

Run:  python app.py        -> http://127.0.0.1:5000
Env:  FITPULSE_DB (local SQLite path), FITPULSE_SECRET (token signing key),
      DATABASE_URL (Postgres connection string; when set, Postgres is used instead of SQLite - this is what Vercel uses)
"""
import os
import secrets
import time
from datetime import date, datetime, timedelta, timezone
from functools import wraps

from flask import Flask, g, jsonify, request, send_from_directory
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from werkzeug.security import check_password_hash, generate_password_hash

import db as dbm
import seed_data

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INSTANCE_DIR = os.path.join(BASE_DIR, "instance")
ON_VERCEL = bool(os.environ.get("VERCEL"))
if not dbm.USE_PG:
    os.makedirs(INSTANCE_DIR, exist_ok=True)

app = Flask(__name__, static_folder="public", static_url_path="")
app.config["DB_PATH"] = os.environ.get("FITPULSE_DB", os.path.join(INSTANCE_DIR, "fitpulse.db"))


def _load_secret():
    env = os.environ.get("FITPULSE_SECRET")
    if env:
        return env
    if ON_VERCEL:
        raise RuntimeError("Set the FITPULSE_SECRET environment variable in your Vercel project settings.")
    path = os.path.join(INSTANCE_DIR, "secret.key")
    if not os.path.exists(path):
        with open(path, "w") as f:
            f.write(secrets.token_hex(32))
    with open(path) as f:
        return f.read().strip()


app.config["SECRET_KEY"] = _load_secret()
TOKEN_MAX_AGE = 60 * 60 * 24 * 30  # 30 days
MEALS = ("breakfast", "mid_morning", "lunch", "snacks", "dinner")


# --------------------------------------------------------------------------- db
def get_db():
    if "db" not in g:
        g.db = dbm.connect(app.config["DB_PATH"])
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()


NEW_USER_COLS = [  # columns added after the first release; added to existing databases on startup
    ("sex", "TEXT CHECK (sex IN ('male','female','other'))"), ("age", "INTEGER"), ("height_cm", "REAL"),
    ("weight_kg", "REAL"), ("activity", "TEXT"),
    ("diet_goal", "TEXT CHECK (diet_goal IN ('cut','maintain','bulk'))"),
    ("protein_target", "INTEGER"), ("carb_target", "INTEGER"), ("fat_target", "INTEGER"),
    # release 2
    ("creatine_opt", "INTEGER NOT NULL DEFAULT 0"), ("creatine_dose_g", "REAL"), ("water_target_ml", "INTEGER"),
    ("recovery_hash", "TEXT"), ("reset_fail", "INTEGER NOT NULL DEFAULT 0"), ("reset_locked_until", "TEXT"),
    ("token_version", "INTEGER NOT NULL DEFAULT 0"), ("starter_v", "INTEGER NOT NULL DEFAULT 0"),
    ("caffeine_limit_mg", "INTEGER"),
]
NEW_FOOD_COLS = [  # community foods (release 2)
    ("source", "TEXT NOT NULL DEFAULT 'builtin'"),  # builtin | custom (private) | community (shared)
    ("is_hidden", "INTEGER NOT NULL DEFAULT 0"), ("author_name", "TEXT"), ("created_at", "TEXT"),
]
NEW_EX_COLS = [  # shared custom exercises (release 3)
    ("shared", "INTEGER NOT NULL DEFAULT 0"), ("author_name", "TEXT"), ("created_at", "TEXT"),
]
MEAL_CHECK = "CHECK (meal_type IN ('breakfast','mid_morning','lunch','snacks','dinner'))"


def _migrate_meals(db):
    """Allow the 5-meal day. Existing rows are copied as-is; nothing is deleted."""
    if dbm.USE_PG:
        for r in db.execute("SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint"
                            " WHERE conrelid = 'public.food_logs'::regclass AND contype = 'c'").fetchall():
            if "meal_type" in r["d"] and "mid_morning" not in r["d"]:
                db.execute(f'ALTER TABLE food_logs DROP CONSTRAINT "{r["conname"]}"')
                db.execute(f"ALTER TABLE food_logs ADD CONSTRAINT food_logs_meal_type_check {MEAL_CHECK}")
        return
    row = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='food_logs'").fetchone()
    if row and "mid_morning" not in row[0]:
        db.executescript(f"""
            PRAGMA foreign_keys = OFF;
            BEGIN;
            CREATE TABLE food_logs_new (
                log_id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
                food_id INTEGER NOT NULL REFERENCES food_items(food_id) ON DELETE CASCADE,
                log_date TEXT NOT NULL,
                meal_type TEXT NOT NULL {MEAL_CHECK},
                servings REAL NOT NULL DEFAULT 1 CHECK (servings > 0)
            );
            INSERT INTO food_logs_new (log_id, user_id, food_id, log_date, meal_type, servings)
                SELECT log_id, user_id, food_id, log_date, meal_type, servings FROM food_logs;
            DROP TABLE food_logs;
            ALTER TABLE food_logs_new RENAME TO food_logs;
            CREATE INDEX IF NOT EXISTS idx_foodlogs_user_date ON food_logs(user_id, log_date);
            COMMIT;
            PRAGMA foreign_keys = ON;
        """)


def _norm(s):
    return " ".join((s or "").lower().split())


def _share_existing_customs(db):
    """Release 3: custom exercises and foods are shared with everyone. Existing private ones are shared too,
    unless the name is already taken (those stay private to their owner, nothing is deleted)."""
    taken = {_norm(r[0]) for r in db.execute("SELECT exercise_name FROM exercises WHERE user_id IS NULL OR shared=1")}
    for r in db.execute("SELECT e.exercise_id, e.exercise_name, u.name FROM exercises e JOIN users u ON u.user_id=e.user_id"
                        " WHERE e.user_id IS NOT NULL AND e.shared=0 ORDER BY e.exercise_id").fetchall():
        if _norm(r["exercise_name"]) not in taken:
            taken.add(_norm(r["exercise_name"]))
            db.execute("UPDATE exercises SET shared=1, author_name=?, created_at=? WHERE exercise_id=?", (r["name"], _now().isoformat(), r["exercise_id"]))
    ftaken = {_norm(r[0]) for r in db.execute("SELECT food_name FROM food_items WHERE source='builtin' OR (source='community' AND is_hidden=0)")}
    for r in db.execute("SELECT f.food_id, f.food_name, u.name FROM food_items f JOIN users u ON u.user_id=f.user_id"
                        " WHERE f.source='custom' ORDER BY f.food_id").fetchall():
        if _norm(r["food_name"]) not in ftaken:
            ftaken.add(_norm(r["food_name"]))
            db.execute("UPDATE food_items SET source='community', author_name=?, created_at=? WHERE food_id=?", (r["name"], _now().isoformat(), r["food_id"]))


def init_db():
    if ON_VERCEL and not dbm.USE_PG:
        raise RuntimeError("Set DATABASE_URL (Postgres) in your Vercel project settings; SQLite can't persist on Vercel.")
    db = dbm.connect(app.config["DB_PATH"], direct=True)
    try:
        with open(os.path.join(BASE_DIR, "schema.sql")) as f:
            schema = f.read()
        if dbm.USE_PG:
            db.execute("SELECT pg_advisory_xact_lock(724001)")  # serialise cold-start setup
            if db.execute("SELECT to_regclass('public.users') AS t").fetchone()["t"] is None:
                db.executescript(dbm.pg_schema(schema))
        else:
            db.executescript(schema)
        def columns(table):
            if dbm.USE_PG:
                return {r["column_name"] for r in db.execute(
                    "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=?", (table,))}
            return {r[1] for r in db.execute(f"PRAGMA table_info({table})")}

        # additive migrations: only ever add columns/tables, never remove or rewrite user data
        for table, cols in (("users", NEW_USER_COLS), ("food_items", NEW_FOOD_COLS), ("exercises", NEW_EX_COLS)):
            have = columns(table)
            for col, ddl in cols:
                if col not in have:
                    db.execute(f"ALTER TABLE {table} ADD COLUMN {col} {dbm.pg_schema(ddl) if dbm.USE_PG else ddl}")
                    if table == "food_items" and col == "source":  # foods users made before sharing existed stay private
                        db.execute("UPDATE food_items SET source='custom' WHERE user_id IS NOT NULL")
        with open(os.path.join(BASE_DIR, "schema_v2.sql")) as f:
            v2 = f.read()
        if dbm.USE_PG:
            if db.execute("SELECT to_regclass('public.weight_logs') AS t").fetchone()["t"] is None:
                db.executescript(dbm.pg_schema(v2))
        else:
            db.executescript(v2)
        with open(os.path.join(BASE_DIR, "schema_v3.sql")) as f:
            v3 = f.read()
        if dbm.USE_PG:
            if db.execute("SELECT to_regclass('public.caffeine_logs') AS t").fetchone()["t"] is None:
                db.executescript(dbm.pg_schema(v3))
        else:
            db.executescript(v3)
        _migrate_meals(db)
        if db.execute("SELECT COUNT(*) FROM exercises WHERE user_id IS NULL").fetchone()[0] == 0:
            db.executemany(
                "INSERT INTO exercises (exercise_name, muscle_group, equipment) VALUES (?,?,?)",
                seed_data.EXERCISES,
            )
        if not dbm.USE_PG:  # migration for SQLite databases created before video support
            if "video_id" not in [r[1] for r in db.execute("PRAGMA table_info(exercises)")]:
                db.execute("ALTER TABLE exercises ADD COLUMN video_id TEXT")
        for ename, grp, equip in seed_data.EXERCISES:  # built-in exercises added in later releases
            if not db.execute("SELECT 1 FROM exercises WHERE exercise_name=? AND user_id IS NULL", (ename,)).fetchone():
                db.execute("INSERT INTO exercises (exercise_name, muscle_group, equipment) VALUES (?,?,?)", (ename, grp, equip))
        for r in db.execute("SELECT exercise_name FROM exercises WHERE user_id IS NULL AND video_id IS NULL").fetchall():
            vid = seed_data.VIDEOS.get(r["exercise_name"])  # exercises with no mapped video fall back to a YouTube search in the app
            if vid:
                db.execute("UPDATE exercises SET video_id=? WHERE exercise_name=? AND user_id IS NULL", (vid, r["exercise_name"]))
        _share_existing_customs(db)
        for old, new in seed_data.OLD_STARTER_NAMES.items():  # the defaults were first added without the "Menon" name
            if db.execute("SELECT 1 FROM routines WHERE routine_name=?", (old,)).fetchone():
                db.execute("UPDATE routines SET routine_name=? WHERE routine_name=? AND user_id IN (SELECT user_id FROM users WHERE starter_v=1)"
                           " AND NOT EXISTS (SELECT 1 FROM routines r2 WHERE r2.user_id=routines.user_id AND r2.routine_name=?)", (new, old, new))
        # everyone gets the default routines once (existing routines are never touched or removed)
        for u in db.execute("SELECT user_id FROM users WHERE starter_v=0").fetchall():
            add_starter_routines(db, u["user_id"])
        if db.execute("SELECT COUNT(*) FROM food_items WHERE source='builtin'").fetchone()[0] == 0:
            db.executemany(
                "INSERT INTO food_items (food_name, cuisine, serving_description, calories, protein, carbohydrates, fats)"
                " VALUES (?,?,?,?,?,?,?)",
                seed_data.FOODS,
            )
        db.commit()
    finally:
        db.close()
    db.close()


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


# --------------------------------------------------------------------------- auth
def _serializer():
    return URLSafeTimedSerializer(app.config["SECRET_KEY"], salt="fitpulse-auth")


def make_token(user_id, version=0):
    return _serializer().dumps({"uid": user_id, "tv": version})  # tv: bumped on password change/reset to sign out old tokens


def login_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return jsonify(error="Authentication required"), 401
        try:
            data = _serializer().loads(header[7:], max_age=TOKEN_MAX_AGE)
        except (BadSignature, SignatureExpired):
            return jsonify(error="Session expired, please log in again"), 401
        user = get_db().execute("SELECT * FROM users WHERE user_id=?", (data["uid"],)).fetchone()
        if not user:
            return jsonify(error="Account not found"), 401
        if data.get("tv", 0) != (user["token_version"] or 0):
            return jsonify(error="Session expired, please log in again"), 401
        g.user = user
        return fn(*a, **kw)

    return wrapper


def public_user(u):
    return {
        "user_id": u["user_id"],
        "name": u["name"],
        "email": u["email"],
        "calorie_target": u["calorie_target"],
        "weight_unit": u["weight_unit"],
        "sleep_target_h": u["sleep_target_h"],
        "weekly_goal": u["weekly_goal"],
        "sex": u["sex"], "age": u["age"], "height_cm": u["height_cm"], "weight_kg": u["weight_kg"],
        "activity": u["activity"], "diet_goal": u["diet_goal"],
        "protein_target": u["protein_target"], "carb_target": u["carb_target"], "fat_target": u["fat_target"],
        "creatine_opt": bool(u["creatine_opt"]), "creatine_dose_g": u["creatine_dose_g"],
        "water_target_ml": u["water_target_ml"], "caffeine_limit_mg": caffeine_limit(u), "has_recovery_code": bool(u["recovery_hash"]),
    }


def err(msg, code=400):
    return jsonify(error=msg), code


def parse_date(s, default=None):
    if not s:
        return default
    try:
        return datetime.strptime(s, "%Y-%m-%d").date()
    except ValueError:
        return None


def num(v, lo=None, hi=None):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if lo is not None and x < lo:
        return None
    if hi is not None and x > hi:
        return None
    return x


def new_recovery_code():
    h = secrets.token_hex(6).upper()
    return f"{h[:4]}-{h[4:8]}-{h[8:]}"


def norm_code(code):
    return "".join(ch for ch in str(code or "").upper() if ch.isalnum())


@app.post("/api/auth/register")
def register():
    d = request.get_json(silent=True) or {}
    name = (d.get("name") or "").strip()
    email = (d.get("email") or "").strip().lower()
    pw = d.get("password") or ""
    target = int(num(d.get("calorie_target", 2200), 800, 6000) or 2200)
    if not name or "@" not in email or len(pw) < 8:
        return err("Enter a name, a valid email and a password of at least 8 characters.")
    db = get_db()
    if db.execute("SELECT 1 FROM users WHERE email=?", (email,)).fetchone():
        return err("An account with that email already exists.", 409)
    uid, code = create_user(db, name, email, generate_password_hash(pw), target)
    user = db.execute("SELECT * FROM users WHERE user_id=?", (uid,)).fetchone()
    return jsonify(token=make_token(uid, user["token_version"]), user=public_user(user), recovery_code=code), 201


def add_starter_routines(db, uid):
    """Give a user the default routines (skips any whose name they already have) and mark them as done."""
    have = {r["routine_name"].lower() for r in db.execute("SELECT routine_name FROM routines WHERE user_id=?", (uid,)).fetchall()}
    for rname, exs in seed_data.STARTERS:
        if rname.lower() in have:
            continue
        rid = db.execute("INSERT INTO routines (user_id, routine_name) VALUES (?,?)", (uid, rname)).lastrowid
        pos = 0
        for ename, sets, reps in exs:
            ex = db.execute("SELECT exercise_id FROM exercises WHERE exercise_name=? AND user_id IS NULL", (ename,)).fetchone()
            if ex:
                db.execute(
                    "INSERT INTO routine_exercises (routine_id, exercise_id, position, target_sets, target_reps) VALUES (?,?,?,?,?)",
                    (rid, ex["exercise_id"], pos, sets, reps),
                )
                pos += 1
    db.execute("UPDATE users SET starter_v=1 WHERE user_id=?", (uid,))


def create_user(db, name, email, pw_hash, target=2200):
    """Insert a user with the starter routines and a recovery code. Returns (user_id, recovery_code)."""
    cur = db.execute(
        "INSERT INTO users (name,email,password_hash,calorie_target) VALUES (?,?,?,?)",
        (name, email, pw_hash, target),
    )
    uid = cur.lastrowid
    add_starter_routines(db, uid)
    code = new_recovery_code()
    db.execute("UPDATE users SET recovery_hash=? WHERE user_id=?", (generate_password_hash(norm_code(code)), uid))
    db.commit()
    return uid, code


GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "").strip()


def verify_google_credential(credential):
    """Ask Google to validate the ID token, then check it was issued for OUR client id. Returns the claims or None."""
    import json as _json
    import urllib.parse
    import urllib.request
    if not GOOGLE_CLIENT_ID or not credential or len(credential) > 4096:
        return None
    try:
        url = "https://oauth2.googleapis.com/tokeninfo?" + urllib.parse.urlencode({"id_token": credential})
        with urllib.request.urlopen(url, timeout=8) as r:
            c = _json.loads(r.read().decode())
    except Exception:
        return None
    if c.get("aud") != GOOGLE_CLIENT_ID or c.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
        return None
    if str(c.get("email_verified")).lower() != "true" or not c.get("email"):
        return None
    try:
        if int(c.get("exp", 0)) < time.time():
            return None
    except (TypeError, ValueError):
        return None
    return c


@app.get("/api/config")
def public_config():
    return jsonify(google_client_id=GOOGLE_CLIENT_ID or None)


@app.post("/api/auth/google")
def google_login():
    d = request.get_json(silent=True) or {}
    if not GOOGLE_CLIENT_ID:
        return err("Google sign-in isn't set up on this server yet.", 503)
    claims = verify_google_credential(d.get("credential"))
    if not claims:
        return err("Google sign-in failed. Please try again.", 401)
    email = claims["email"].strip().lower()
    db = get_db()
    user = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    code = None
    if not user:
        name = (claims.get("name") or email.split("@")[0]).strip()[:80] or "Athlete"
        # Google-only accounts get an unusable random password; they can set one later via the recovery code flow.
        uid, code = create_user(db, name, email, generate_password_hash(secrets.token_urlsafe(32)), 2200)
        user = db.execute("SELECT * FROM users WHERE user_id=?", (uid,)).fetchone()
    return jsonify(token=make_token(user["user_id"], user["token_version"]), user=public_user(user), recovery_code=code), (201 if code else 200)


@app.post("/api/auth/login")
def login():
    d = request.get_json(silent=True) or {}
    email = (d.get("email") or "").strip().lower()
    user = get_db().execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if not user or not check_password_hash(user["password_hash"], d.get("password") or ""):
        return err("Incorrect email or password.", 401)
    return jsonify(token=make_token(user["user_id"], user["token_version"]), user=public_user(user))


@app.get("/api/me")
@login_required
def me():
    return jsonify(public_user(g.user))


@app.put("/api/me")
@login_required
def update_me():
    d = request.get_json(silent=True) or {}
    u = g.user
    name = (d.get("name") or u["name"]).strip() or u["name"]
    target = num(d.get("calorie_target", u["calorie_target"]), 800, 6000)
    sleep_t = num(d.get("sleep_target_h", u["sleep_target_h"]), 3, 14)
    goal = num(d.get("weekly_goal", u["weekly_goal"]), 1, 14)
    unit = d.get("weight_unit", u["weight_unit"])
    if None in (target, sleep_t, goal) or unit not in ("kg", "lb"):
        return err("One of the values is out of range.")

    def opt(key, lo, hi, as_int=False):  # optional number: missing -> keep, blank -> clear, else must be in range
        if key not in d:
            return u[key]
        if d[key] in (None, ""):
            return None
        x = num(d[key], lo, hi)
        if x is None:
            raise ValueError(f"{key.replace('_', ' ')} is out of range.")
        return int(round(x)) if as_int else x

    try:
        age, height, weight = opt("age", 18, 90, True), opt("height_cm", 120, 230), opt("weight_kg", 30, 300)
        p_t, c_t, f_t = opt("protein_target", 10, 500, True), opt("carb_target", 0, 1000, True), opt("fat_target", 10, 400, True)
    except ValueError as e:
        return err(str(e))
    try:
        dose = opt("creatine_dose_g", 1, 10)
        water_t = opt("water_target_ml", 500, 8000, True)
        caf_t = opt("caffeine_limit_mg", 50, 800, True)
    except ValueError as e:
        return err(str(e))
    creatine_opt = 1 if d.get("creatine_opt", bool(u["creatine_opt"])) in (True, 1, "1", "true") else 0
    sex = d.get("sex", u["sex"]) or None
    activity = d.get("activity", u["activity"]) or None
    diet_goal = d.get("diet_goal", u["diet_goal"]) or None
    if sex not in (None, "male", "female", "other") or diet_goal not in (None, "cut", "maintain", "bulk") \
            or activity not in (None, *ACTIVITY):
        return err("Choose valid options for sex, training level and goal.")
    db = get_db()
    db.execute(
        "UPDATE users SET name=?, calorie_target=?, sleep_target_h=?, weekly_goal=?, weight_unit=?,"
        " sex=?, age=?, height_cm=?, weight_kg=?, activity=?, diet_goal=?, protein_target=?, carb_target=?, fat_target=?,"
        " creatine_opt=?, creatine_dose_g=?, water_target_ml=?, caffeine_limit_mg=? WHERE user_id=?",
        (name, int(target), sleep_t, int(goal), unit, sex, age, height, weight, activity, diet_goal, p_t, c_t, f_t,
         creatine_opt, dose, water_t, caf_t, u["user_id"]),
    )
    db.commit()
    return jsonify(public_user(db.execute("SELECT * FROM users WHERE user_id=?", (u["user_id"],)).fetchone()))


# --------------------------------------------------------------------------- nutrition goal calculator
ACTIVITY = {  # multiplier on resting energy use (BMR); weight training counts toward the level chosen
    "sedentary": 1.2,    # little or no exercise
    "light": 1.375,      # trains 1-3 days a week
    "moderate": 1.55,    # trains 3-5 days a week
    "high": 1.725,       # trains 6-7 days a week
    "athlete": 1.9,      # hard daily training or a physical job
}
DIET_GOALS = {  # (calorie change vs maintenance, protein g per kg)
    "cut": (-0.20, 2.2),
    "maintain": (0.0, 1.8),
    "bulk": (0.10, 1.8),
}
KCAL_FLOOR = {"male": 1500, "female": 1200, "other": 1350}
WATER_ML_PER_KG = {"cut": 40, "maintain": 30, "bulk": 50}   # rough planning figures; capped to 2.0-4.5 L
CREATINE_DEFAULT_G = 3  # creatine monohydrate: 3-5 g/day is the usual range; ~2 g/day comes from the body and diet


def calc_targets(sex, age, height_cm, weight_kg, activity, goal):
    """Estimate daily calories and macros. Mifflin-St Jeor BMR x activity = maintenance (TDEE);
    cut = -20 %, bulk = +10 % (a lean bulk); protein 1.8-2.2 g/kg, fat >= 0.8 g/kg and >= 25 % of calories,
    carbohydrate = the remaining calories. Estimates only: individual needs vary."""
    if sex not in KCAL_FLOOR or activity not in ACTIVITY or goal not in DIET_GOALS:
        raise ValueError("Choose your sex, training level and goal.")
    if not (isinstance(age, (int, float)) and 18 <= age <= 90):
        raise ValueError("This calculator is for adults aged 18-90. If you're under 18, ask a doctor or registered dietitian.")
    if not (isinstance(height_cm, (int, float)) and 120 <= height_cm <= 230):
        raise ValueError("Height should be between 120 and 230 cm.")
    if not (isinstance(weight_kg, (int, float)) and 30 <= weight_kg <= 300):
        raise ValueError("Weight should be between 30 and 300 kg.")
    h_m = height_cm / 100
    bmi = weight_kg / (h_m * h_m)
    if goal == "cut" and bmi < 18.5:
        raise ValueError("A calorie deficit isn't recommended at your current weight. Choose Maintain or Bulk, "
                         "or talk to a doctor or dietitian.")
    sex_term = {"male": 5, "female": -161, "other": -78}[sex]
    bmr = 10 * weight_kg + 6.25 * height_cm - 5 * age + sex_term
    tdee = bmr * ACTIVITY[activity]
    change, protein_per_kg = DIET_GOALS[goal]
    kcal = tdee * (1 + change)
    notes = []
    floor = max(bmr, KCAL_FLOOR[sex])
    if kcal < floor:
        kcal = floor
        notes.append("Calories were raised to a safe minimum. Don't eat below this without medical supervision.")
    kcal = round(kcal / 10) * 10
    # very high body weights: base protein and fat on a reference weight at BMI 30 instead of total weight
    basis = min(weight_kg, 30 * h_m * h_m)
    protein = round(protein_per_kg * basis)
    fat = round(max(0.8 * basis, 0.25 * kcal / 9))
    carbs = max(0, round((kcal - 4 * protein - 9 * fat) / 4))
    if carbs < 100:
        notes.append("Carbs are what's left after protein and fat, so they're low here. A smaller deficit or more activity gives more room.")
    if basis < weight_kg:
        notes.append("Protein and fat are based on a reference weight (BMI 30), not your full body weight.")
    water = int(min(4500, max(2000, round(weight_kg * WATER_ML_PER_KG[goal] / 250) * 250)))
    weekly = round((kcal - tdee) * 7 / 7700, 2)  # rule of thumb: ~7700 kcal per kg of body weight
    return {
        "bmr": round(bmr), "tdee": round(tdee), "calories": int(kcal), "protein": int(protein), "carbs": int(carbs),
        "fat": int(fat), "protein_per_kg": protein_per_kg, "est_weekly_change_kg": weekly, "bmi": round(bmi, 1),
        "goal": goal, "notes": notes, "water_ml": water, "creatine_g": CREATINE_DEFAULT_G,
        "method": "Mifflin-St Jeor BMR x activity level, then -20% (cut) / 0% (maintain) / +10% (bulk).",
    }


@app.post("/api/targets/calculate")
@login_required
def targets_calculate():
    d = request.get_json(silent=True) or {}
    try:
        return jsonify(calc_targets(d.get("sex"), num(d.get("age")), num(d.get("height_cm")), num(d.get("weight_kg")),
                                    d.get("activity"), d.get("goal")))
    except ValueError as e:
        return err(str(e))


@app.get("/api/me/export")
@login_required
def export_data():
    """Data control: download everything stored about the current user."""
    db, uid = get_db(), g.user["user_id"]
    out = {"profile": public_user(g.user)}
    out["workout_sessions"] = rows(db.execute("SELECT * FROM workout_sessions WHERE user_id=?", (uid,)))
    out["workout_sets"] = rows(db.execute(
        "SELECT s.* FROM workout_sets s JOIN workout_sessions w ON w.session_id=s.session_id WHERE w.user_id=?", (uid,)))
    out["routines"] = rows(db.execute("SELECT * FROM routines WHERE user_id=?", (uid,)))
    out["food_logs"] = rows(db.execute("SELECT * FROM food_logs WHERE user_id=?", (uid,)))
    out["custom_foods"] = rows(db.execute("SELECT * FROM food_items WHERE user_id=?", (uid,)))
    out["weight_logs"] = rows(db.execute("SELECT * FROM weight_logs WHERE user_id=?", (uid,)))
    out["water_logs"] = rows(db.execute("SELECT * FROM water_logs WHERE user_id=?", (uid,)))
    out["caffeine_logs"] = rows(db.execute("SELECT * FROM caffeine_logs WHERE user_id=?", (uid,)))
    out["creatine_logs"] = rows(db.execute("SELECT * FROM creatine_logs WHERE user_id=?", (uid,)))
    out["custom_exercises"] = rows(db.execute("SELECT * FROM exercises WHERE user_id=?", (uid,)))
    out["sleep_logs"] = rows(db.execute("SELECT * FROM sleep_logs WHERE user_id=?", (uid,)))
    return jsonify(out)


@app.delete("/api/me")
@login_required
def delete_me():
    """Data control: permanently delete the account and all its data."""
    db, uid = get_db(), g.user["user_id"]
    # shared foods that other people have logged stay available (without your name); everything else of yours is deleted
    db.execute("UPDATE food_items SET user_id=NULL, author_name='Former member' WHERE user_id=? AND source='community'"
               " AND EXISTS (SELECT 1 FROM food_logs fl WHERE fl.food_id=food_items.food_id AND fl.user_id<>?)", (uid, uid))
    # shared exercises stay in the library (without your name) because other people's routines and logs may use them
    db.execute("UPDATE exercises SET user_id=NULL, author_name='Former member' WHERE user_id=? AND shared=1", (uid,))
    db.execute("DELETE FROM users WHERE user_id=?", (uid,))
    db.commit()
    return jsonify(ok=True)


# --------------------------------------------------------------------------- exercises
@app.get("/api/exercises")
@login_required
def list_exercises():
    q = (request.args.get("q") or "").strip()
    muscle = (request.args.get("muscle") or "").strip()
    equip = (request.args.get("equipment") or "").strip()
    sql = "SELECT e.*, CASE WHEN e.shared=1 THEN COALESCE(u.name, e.author_name) END AS author FROM exercises e LEFT JOIN users u ON u.user_id=e.user_id WHERE (e.user_id IS NULL OR e.shared=1 OR e.user_id=?)"
    args = [g.user["user_id"]]
    if q:
        sql += " AND (e.exercise_name LIKE ? OR (e.shared=1 AND COALESCE(u.name, e.author_name, '') LIKE ?))"
        args += [f"%{q}%", f"%{q}%"]
    if muscle:
        sql += " AND e.muscle_group=?"
        args.append(muscle)
    if equip:
        sql += " AND e.equipment=?"
        args.append(equip)
    sql += " ORDER BY e.muscle_group, e.exercise_name"
    db = get_db()
    data = rows(db.execute(sql, args))
    meta = {
        "muscles": [r[0] for r in db.execute("SELECT DISTINCT muscle_group FROM exercises ORDER BY 1")],
        "equipment": [r[0] for r in db.execute("SELECT DISTINCT equipment FROM exercises ORDER BY 1")],
    }
    return jsonify(items=data, **meta)


EX_PER_DAY, EX_TOTAL = 5, 50


@app.post("/api/exercises")
@login_required
def add_exercise():
    """Custom exercises are shared with everyone. Names are unique across the whole library, so there is only ever one 'Cable Fly'."""
    d = request.get_json(silent=True) or {}
    name = " ".join((d.get("exercise_name") or "").split())
    muscle = (d.get("muscle_group") or "").strip()
    equip = (d.get("equipment") or "").strip()
    if not (name and muscle and equip):
        return err("Name, muscle group and equipment are required.")
    if not 2 <= len(name) <= 60 or len(muscle) > 30 or len(equip) > 30:
        return err("Keep the exercise name between 2 and 60 characters.")
    if any(x in name.lower() for x in ("http", "www.", ".com", "@")):
        return err("Exercise names can't contain links or email addresses.")
    db, uid = get_db(), g.user["user_id"]
    dup = db.execute(
        "SELECT e.exercise_id, e.exercise_name, COALESCE(u.name, e.author_name) AS author FROM exercises e LEFT JOIN users u ON u.user_id=e.user_id"
        " WHERE LOWER(e.exercise_name)=? AND (e.user_id IS NULL OR e.shared=1 OR e.user_id=?)", (name.lower(), uid)).fetchone()
    if dup:
        who = f" (added by {dup['author']})" if dup["author"] else ""
        return jsonify(error=f"'{dup['exercise_name']}' already exists{who}. Search for it and use that one.", exercise_id=dup["exercise_id"]), 409
    since = (_now() - timedelta(hours=24)).isoformat()
    if db.execute("SELECT COUNT(*) FROM exercises WHERE user_id=? AND shared=1 AND created_at>=?", (uid, since)).fetchone()[0] >= EX_PER_DAY:
        return err(f"You can add up to {EX_PER_DAY} new exercises per day. Try again tomorrow.", 429)
    if db.execute("SELECT COUNT(*) FROM exercises WHERE user_id=? AND shared=1", (uid,)).fetchone()[0] >= EX_TOTAL:
        return err(f"You've reached the limit of {EX_TOTAL} custom exercises.", 429)
    try:
        cur = db.execute(
            "INSERT INTO exercises (exercise_name, muscle_group, equipment, user_id, shared, author_name, created_at) VALUES (?,?,?,?,1,?,?)",
            (name, muscle, equip, uid, g.user["name"], _now().isoformat()),
        )
    except dbm.IntegrityError:
        return err("That exercise already exists.", 409)
    db.commit()
    return jsonify(exercise_id=cur.lastrowid, exercise_name=name, muscle_group=muscle, equipment=equip, shared=1, author=g.user["name"]), 201


# --------------------------------------------------------------------------- routines
def _routine_dict(db, r):
    items = rows(db.execute(
        "SELECT re.id, re.exercise_id, re.position, re.target_sets, re.target_reps, e.exercise_name, e.muscle_group, e.equipment"
        " FROM routine_exercises re JOIN exercises e ON e.exercise_id=re.exercise_id"
        " WHERE re.routine_id=? ORDER BY re.position", (r["routine_id"],)))
    return {"routine_id": r["routine_id"], "routine_name": r["routine_name"], "notes": r["notes"], "exercises": items}


def _save_routine_exercises(db, rid, exercises):
    db.execute("DELETE FROM routine_exercises WHERE routine_id=?", (rid,))
    for pos, ex in enumerate(exercises or []):
        eid = ex.get("exercise_id")
        if not db.execute("SELECT 1 FROM exercises WHERE exercise_id=? AND (user_id IS NULL OR shared=1 OR user_id=?)",
                          (eid, g.user["user_id"])).fetchone():
            continue
        ts = int(num(ex.get("target_sets", 3), 1, 20) or 3)
        tr = int(num(ex.get("target_reps", 10), 1, 100) or 10)
        db.execute(
            "INSERT INTO routine_exercises (routine_id, exercise_id, position, target_sets, target_reps) VALUES (?,?,?,?,?)",
            (rid, eid, pos, ts, tr),
        )


@app.get("/api/routines")
@login_required
def list_routines():
    db = get_db()
    rs = db.execute("SELECT * FROM routines WHERE user_id=? ORDER BY routine_name", (g.user["user_id"],)).fetchall()
    return jsonify([_routine_dict(db, r) for r in rs])


@app.post("/api/routines")
@login_required
def create_routine():
    d = request.get_json(silent=True) or {}
    name = (d.get("routine_name") or "").strip()
    if not name:
        return err("Give the routine a name.")
    db = get_db()
    rid = db.execute("INSERT INTO routines (user_id, routine_name, notes) VALUES (?,?,?)",
                     (g.user["user_id"], name, (d.get("notes") or "").strip())).lastrowid
    _save_routine_exercises(db, rid, d.get("exercises"))
    db.commit()
    r = db.execute("SELECT * FROM routines WHERE routine_id=?", (rid,)).fetchone()
    return jsonify(_routine_dict(db, r)), 201


@app.put("/api/routines/<int:rid>")
@login_required
def update_routine(rid):
    db = get_db()
    r = db.execute("SELECT * FROM routines WHERE routine_id=? AND user_id=?", (rid, g.user["user_id"])).fetchone()
    if not r:
        return err("Routine not found.", 404)
    d = request.get_json(silent=True) or {}
    name = (d.get("routine_name") or r["routine_name"]).strip()
    db.execute("UPDATE routines SET routine_name=?, notes=? WHERE routine_id=?",
               (name, (d.get("notes", r["notes"]) or "").strip(), rid))
    if "exercises" in d:
        _save_routine_exercises(db, rid, d["exercises"])
    db.commit()
    r = db.execute("SELECT * FROM routines WHERE routine_id=?", (rid,)).fetchone()
    return jsonify(_routine_dict(db, r))


@app.delete("/api/routines/<int:rid>")
@login_required
def delete_routine(rid):
    db = get_db()
    cur = db.execute("DELETE FROM routines WHERE routine_id=? AND user_id=?", (rid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Routine not found.", 404)


# --------------------------------------------------------------------------- workout sessions
def _session_dict(db, s, with_sets=True):
    agg = db.execute(
        "SELECT COUNT(*) AS n_sets, COALESCE(SUM(weight*repetitions),0) AS volume,"
        " COUNT(DISTINCT exercise_id) AS n_exercises FROM workout_sets WHERE session_id=?", (s["session_id"],)).fetchone()
    out = dict(s)
    out.update(n_sets=agg["n_sets"], volume=round(agg["volume"], 1), n_exercises=agg["n_exercises"])
    if with_sets:
        out["sets"] = rows(db.execute(
            "SELECT ws.set_id, ws.exercise_id, e.exercise_name, e.muscle_group, ws.set_number, ws.repetitions, ws.weight"
            " FROM workout_sets ws JOIN exercises e ON e.exercise_id=ws.exercise_id"
            " WHERE ws.session_id=? ORDER BY ws.set_id", (s["session_id"],)))
    return out


def _validate_sets(db, sets):
    clean, counters = [], {}
    for s in sets or []:
        eid = s.get("exercise_id")
        reps = num(s.get("repetitions"), 1, 1000)
        weight = num(s.get("weight", 0), 0, 2000)
        if reps is None or weight is None:
            continue  # skip blank / invalid rows (e.g. unfilled template rows)
        if not db.execute("SELECT 1 FROM exercises WHERE exercise_id=? AND (user_id IS NULL OR shared=1 OR user_id=?)",
                          (eid, g.user["user_id"])).fetchone():
            return None
        counters[eid] = counters.get(eid, 0) + 1
        clean.append((eid, counters[eid], int(reps), weight))
    return clean


@app.get("/api/sessions")
@login_required
def list_sessions():
    db = get_db()
    limit = int(num(request.args.get("limit", 50), 1, 500) or 50)
    q = (request.args.get("q") or "").strip()
    sql, args = "SELECT * FROM workout_sessions s WHERE s.user_id=?", [g.user["user_id"]]
    if q:  # search by workout name, notes or an exercise done in the session
        sql += (" AND (s.routine_name LIKE ? OR s.notes LIKE ? OR EXISTS (SELECT 1 FROM workout_sets ws JOIN exercises e"
                " ON e.exercise_id=ws.exercise_id WHERE ws.session_id=s.session_id AND e.exercise_name LIKE ?))")
        args += [f"%{q}%"] * 3
    ss = db.execute(sql + " ORDER BY s.session_date DESC, s.session_id DESC LIMIT ?", (*args, limit)).fetchall()
    return jsonify([_session_dict(db, s, with_sets=request.args.get("sets") == "1") for s in ss])


@app.get("/api/sessions/<int:sid>")
@login_required
def get_session(sid):
    db = get_db()
    s = db.execute("SELECT * FROM workout_sessions WHERE session_id=? AND user_id=?", (sid, g.user["user_id"])).fetchone()
    return jsonify(_session_dict(db, s)) if s else err("Session not found.", 404)


@app.post("/api/sessions")
@login_required
def create_session():
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("session_date"), date.today())
    if day is None:
        return err("Invalid date.")
    db = get_db()
    sets = _validate_sets(db, d.get("sets"))
    if sets is None:
        return err("Unknown exercise in sets.")
    if not sets:
        return err("Log at least one set with reps.")
    sid = db.execute(
        "INSERT INTO workout_sessions (user_id, session_date, routine_name, notes) VALUES (?,?,?,?)",
        (g.user["user_id"], day.isoformat(), (d.get("routine_name") or "").strip(), (d.get("notes") or "").strip()),
    ).lastrowid
    db.executemany(
        "INSERT INTO workout_sets (session_id, exercise_id, set_number, repetitions, weight) VALUES (?,?,?,?,?)",
        [(sid, *s) for s in sets],
    )
    db.commit()
    s = db.execute("SELECT * FROM workout_sessions WHERE session_id=?", (sid,)).fetchone()
    return jsonify(_session_dict(db, s)), 201


@app.put("/api/sessions/<int:sid>")
@login_required
def update_session(sid):
    db = get_db()
    s = db.execute("SELECT * FROM workout_sessions WHERE session_id=? AND user_id=?", (sid, g.user["user_id"])).fetchone()
    if not s:
        return err("Session not found.", 404)
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("session_date"), parse_date(s["session_date"]))
    if day is None:
        return err("Invalid date.")
    db.execute("UPDATE workout_sessions SET session_date=?, routine_name=?, notes=? WHERE session_id=?",
               (day.isoformat(), (d.get("routine_name", s["routine_name"]) or "").strip(),
                (d.get("notes", s["notes"]) or "").strip(), sid))
    if "sets" in d:
        sets = _validate_sets(db, d["sets"])
        if sets is None:
            return err("Unknown exercise in sets.")
        if not sets:
            return err("A session needs at least one set.")
        db.execute("DELETE FROM workout_sets WHERE session_id=?", (sid,))
        db.executemany(
            "INSERT INTO workout_sets (session_id, exercise_id, set_number, repetitions, weight) VALUES (?,?,?,?,?)",
            [(sid, *x) for x in sets],
        )
    db.commit()
    s = db.execute("SELECT * FROM workout_sessions WHERE session_id=?", (sid,)).fetchone()
    return jsonify(_session_dict(db, s))


@app.delete("/api/sessions/<int:sid>")
@login_required
def delete_session(sid):
    db = get_db()
    cur = db.execute("DELETE FROM workout_sessions WHERE session_id=? AND user_id=?", (sid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Session not found.", 404)


@app.get("/api/last-sets/<int:eid>")
@login_required
def last_sets(eid):
    """Sets from the most recent session containing this exercise (to prefill the logger)."""
    db = get_db()
    row = db.execute(
        "SELECT ws.session_id, s.session_date FROM workout_sets ws JOIN workout_sessions s ON s.session_id=ws.session_id"
        " WHERE s.user_id=? AND ws.exercise_id=? ORDER BY s.session_date DESC, s.session_id DESC LIMIT 1",
        (g.user["user_id"], eid)).fetchone()
    if not row:
        return jsonify(date=None, sets=[])
    sets = rows(db.execute(
        "SELECT set_number, repetitions, weight FROM workout_sets WHERE session_id=? AND exercise_id=? ORDER BY set_number",
        (row["session_id"], eid)))
    return jsonify(date=row["session_date"], sets=sets)


# --------------------------------------------------------------------------- progress
def epley(weight, reps):
    return weight * (1 + reps / 30.0) if reps > 1 else weight


@app.get("/api/progress/exercise/<int:eid>")
@login_required
def exercise_progress(eid):
    """Per-session max weight, volume, and estimated 1RM for one exercise, plus personal records."""
    db = get_db()
    ex = db.execute("SELECT * FROM exercises WHERE exercise_id=? AND (user_id IS NULL OR shared=1 OR user_id=?)",
                    (eid, g.user["user_id"])).fetchone()
    if not ex:
        return err("Exercise not found.", 404)
    sets = db.execute(
        "SELECT s.session_id, s.session_date, ws.repetitions, ws.weight FROM workout_sets ws"
        " JOIN workout_sessions s ON s.session_id=ws.session_id WHERE s.user_id=? AND ws.exercise_id=?"
        " ORDER BY s.session_date, s.session_id", (g.user["user_id"], eid)).fetchall()
    by_session = {}
    for r in sets:
        k = r["session_id"]
        e = by_session.setdefault(k, {"date": r["session_date"], "max_weight": 0, "volume": 0, "est_1rm": 0, "sets": 0})
        e["max_weight"] = max(e["max_weight"], r["weight"])
        e["volume"] += r["weight"] * r["repetitions"]
        e["est_1rm"] = max(e["est_1rm"], epley(r["weight"], r["repetitions"]))
        e["sets"] += 1
    series = [{**v, "volume": round(v["volume"], 1), "est_1rm": round(v["est_1rm"], 1)} for v in by_session.values()]
    prs = {}
    if series:
        best_w = max(series, key=lambda x: x["max_weight"])
        best_v = max(series, key=lambda x: x["volume"])
        best_e = max(series, key=lambda x: x["est_1rm"])
        prs = {"max_weight": {"value": best_w["max_weight"], "date": best_w["date"]},
               "session_volume": {"value": best_v["volume"], "date": best_v["date"]},
               "est_1rm": {"value": best_e["est_1rm"], "date": best_e["date"]}}
    return jsonify(exercise=dict(ex), series=series, prs=prs)


@app.get("/api/progress/exercises")
@login_required
def trained_exercises():
    """Exercises the user has actually logged (for the progress selector)."""
    return jsonify(rows(get_db().execute(
        "SELECT e.exercise_id, e.exercise_name, e.muscle_group, COUNT(DISTINCT ws.session_id) AS sessions"
        " FROM workout_sets ws JOIN workout_sessions s ON s.session_id=ws.session_id"
        " JOIN exercises e ON e.exercise_id=ws.exercise_id WHERE s.user_id=?"
        " GROUP BY e.exercise_id ORDER BY sessions DESC, e.exercise_name", (g.user["user_id"],))))


# --------------------------------------------------------------------------- foods & food logs
# community foods: anyone can share a food (shown with their name); spam limits keep the shared list clean
SHARE_PER_DAY, SHARE_TOTAL, REPORTS_TO_HIDE = 5, 100, 3
VISIBLE = "(f.source='builtin' OR (f.source='community' AND f.is_hidden=0) OR f.user_id=?)"


def _food_fields(d, sharing):
    name = " ".join((d.get("food_name") or "").split())
    serving = " ".join((d.get("serving_description") or "").split())
    cal = num(d.get("calories"), 0, 3000)
    if not name or not serving or cal is None:
        return None, "Name, serving size and calories (0-3000) are required."
    if not (2 <= len(name) <= 60 and len(serving) <= 60):
        return None, "Keep the name between 2 and 60 characters and the serving under 60."
    low = (name + " " + serving).lower()
    if any(x in low for x in ("http", "www.", ".com", "@")):
        return None, "Food names can't contain links or email addresses."
    vals = []
    for k, cap in (("protein", 300), ("carbohydrates", 600), ("fats", 300)):
        v = d.get(k)
        vals.append(None if v in (None, "") else num(v, 0, cap))
        if v not in (None, "") and vals[-1] is None:
            return None, f"{k.capitalize()} must be a number between 0 and {cap}."
    if sharing and None not in vals and 4 * vals[0] + 4 * vals[1] + 9 * vals[2] > 1.35 * cal + 30:
        return None, "The protein, carbs and fats add up to more calories than you entered. Please check the numbers."
    return {"name": name, "serving": serving, "cal": cal, "vals": vals,
            "cuisine": " ".join((d.get("cuisine") or "Custom").split())[:30] or "Custom"}, None


def _check_can_share(db, uid, f, exclude_id=None):
    """Returns (error_message, status) or None. Enforces rate limits and duplicate detection."""
    since = (_now() - timedelta(hours=24)).isoformat()
    if db.execute("SELECT COUNT(*) FROM food_items WHERE user_id=? AND source='community' AND created_at>=?",
                  (uid, since)).fetchone()[0] >= SHARE_PER_DAY:
        return f"You can share up to {SHARE_PER_DAY} foods per day. Try again tomorrow.", 429
    if db.execute("SELECT COUNT(*) FROM food_items WHERE user_id=? AND source='community'", (uid,)).fetchone()[0] >= SHARE_TOTAL:
        return f"You've reached the limit of {SHARE_TOTAL} shared foods.", 429
    dup = db.execute(
        "SELECT f.food_id, COALESCE(u.name, f.author_name, 'Former member') AS author FROM food_items f"
        " LEFT JOIN users u ON u.user_id=f.user_id"
        " WHERE (f.source='builtin' OR (f.source='community' AND f.is_hidden=0)) AND LOWER(f.food_name)=?"
        " AND f.food_id<>?", (" ".join(f["name"].lower().split()), exclude_id or -1)).fetchone()
    if dup:
        return f"'{f['name']}' already exists in the food list (added by {dup['author']}). Search for it and change the servings instead of adding it again.", 409
    return None


def _food_row(db, fid, uid):
    return dict(db.execute(
        "SELECT f.*, CASE WHEN f.source='community' THEN COALESCE(u.name, f.author_name, 'Former member') END AS author,"
        " CASE WHEN f.user_id=? THEN 1 ELSE 0 END AS mine FROM food_items f LEFT JOIN users u ON u.user_id=f.user_id"
        " WHERE f.food_id=?", (uid, fid)).fetchone())


@app.get("/api/foods")
@login_required
def search_foods():
    q = (request.args.get("q") or "").strip()
    cuisine = (request.args.get("cuisine") or "").strip()
    uid = g.user["user_id"]
    sql = ("SELECT f.*, CASE WHEN f.source='community' THEN COALESCE(u.name, f.author_name, 'Former member') END AS author,"
           " CASE WHEN f.user_id=? THEN 1 ELSE 0 END AS mine FROM food_items f LEFT JOIN users u ON u.user_id=f.user_id"
           " WHERE " + VISIBLE)
    args = [uid, uid]
    if q:  # matches the food name, or the name of the person who shared it
        sql += " AND (f.food_name LIKE ? OR (f.source='community' AND COALESCE(u.name, f.author_name, '') LIKE ?))"
        args += [f"%{q}%", f"%{q}%"]
    if cuisine == "Community":
        sql += " AND f.source='community'"
    elif cuisine in ("My foods", "Custom"):
        sql += " AND f.user_id=? AND f.source IN ('custom','community')"
        args.append(uid)
    elif cuisine:
        sql += " AND f.cuisine=?"
        args.append(cuisine)
    sql += " ORDER BY CASE f.source WHEN 'builtin' THEN 0 WHEN 'community' THEN 1 ELSE 2 END, f.cuisine, f.food_name LIMIT 200"
    db = get_db()
    cuisines = [r[0] for r in db.execute("SELECT DISTINCT cuisine FROM food_items WHERE source='builtin' ORDER BY 1")]
    return jsonify(items=rows(db.execute(sql, args)), cuisines=cuisines)


@app.post("/api/foods")
@login_required
def add_food():
    d = request.get_json(silent=True) or {}
    share = True  # every food someone adds goes into the shared list, one entry per name
    f, msg = _food_fields(d, share)
    if msg:
        return err(msg)
    db, uid = get_db(), g.user["user_id"]
    problem = _check_can_share(db, uid, f)
    if problem:
        return err(*problem)
    cur = db.execute(
        "INSERT INTO food_items (food_name, cuisine, serving_description, calories, protein, carbohydrates, fats, user_id,"
        " source, author_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (f["name"], f["cuisine"], f["serving"], f["cal"], *f["vals"], uid, "community" if share else "custom",
         g.user["name"] if share else None, _now().isoformat()))
    db.commit()
    return jsonify(_food_row(db, cur.lastrowid, uid)), 201


@app.post("/api/foods/<int:fid>/share")
@login_required
def share_food(fid):
    db, uid = get_db(), g.user["user_id"]
    row = db.execute("SELECT * FROM food_items WHERE food_id=? AND user_id=? AND source='custom'", (fid, uid)).fetchone()
    if not row:
        return err("Only your own private foods can be shared.", 404)
    f, msg = _food_fields({"food_name": row["food_name"], "serving_description": row["serving_description"], "calories": row["calories"],
                           "protein": row["protein"], "carbohydrates": row["carbohydrates"], "fats": row["fats"],
                           "cuisine": row["cuisine"]}, True)
    if msg:
        return err(msg)
    problem = _check_can_share(db, uid, f, exclude_id=fid)
    if problem:
        return err(*problem)
    db.execute("UPDATE food_items SET source='community', author_name=?, created_at=? WHERE food_id=?",
               (g.user["name"], _now().isoformat(), fid))
    db.commit()
    return jsonify(_food_row(db, fid, uid))


@app.put("/api/foods/<int:fid>")
@login_required
def edit_food(fid):
    """The person who added a food can correct its details (name stays unique across the list)."""
    d = request.get_json(silent=True) or {}
    db, uid = get_db(), g.user["user_id"]
    row = db.execute("SELECT * FROM food_items WHERE food_id=? AND user_id=? AND source IN ('community','custom')", (fid, uid)).fetchone()
    if not row:
        return err("You can only edit foods you added.", 404)
    f, msg = _food_fields(d, True)
    if msg:
        return err(msg)
    dup = db.execute(
        "SELECT COALESCE(u.name, f.author_name, 'Former member') AS author FROM food_items f LEFT JOIN users u ON u.user_id=f.user_id"
        " WHERE (f.source='builtin' OR (f.source='community' AND f.is_hidden=0)) AND LOWER(f.food_name)=? AND f.food_id<>?",
        (" ".join(f["name"].lower().split()), fid)).fetchone()
    if dup:
        return err(f"'{f['name']}' already exists in the food list (added by {dup['author']}).", 409)
    db.execute("UPDATE food_items SET food_name=?, cuisine=?, serving_description=?, calories=?, protein=?, carbohydrates=?, fats=? WHERE food_id=?",
               (f["name"], f["cuisine"], f["serving"], f["cal"], *f["vals"], fid))
    db.commit()
    return jsonify(_food_row(db, fid, uid))


@app.post("/api/foods/<int:fid>/report")
@login_required
def report_food(fid):
    db, uid = get_db(), g.user["user_id"]
    row = db.execute("SELECT * FROM food_items WHERE food_id=? AND source='community'", (fid,)).fetchone()
    if not row or row["user_id"] == uid:
        return err("You can only report other people's shared foods.", 404)
    reason = ((request.get_json(silent=True) or {}).get("reason") or "").strip()[:200]
    try:
        db.execute("INSERT INTO food_reports (food_id, user_id, reason) VALUES (?,?,?)", (fid, uid, reason))
    except dbm.IntegrityError:
        return err("You've already reported this food.", 409)
    n = db.execute("SELECT COUNT(*) FROM food_reports WHERE food_id=?", (fid,)).fetchone()[0]
    hidden = n >= REPORTS_TO_HIDE
    if hidden:
        db.execute("UPDATE food_items SET is_hidden=1 WHERE food_id=?", (fid,))
    db.commit()
    return jsonify(ok=True, hidden=hidden)


@app.delete("/api/foods/<int:fid>")
@login_required
def delete_food(fid):
    db, uid = get_db(), g.user["user_id"]
    row = db.execute("SELECT * FROM food_items WHERE food_id=? AND user_id=? AND source IN ('custom','community')", (fid, uid)).fetchone()
    if not row:
        return err("Custom food not found.", 404)
    used_by_others = db.execute("SELECT 1 FROM food_logs WHERE food_id=? AND user_id<>?", (fid, uid)).fetchone()
    if row["source"] == "community" and used_by_others:
        # other people's diaries use it: remove it from your account and your own entries, keep it for them (without your name)
        db.execute("DELETE FROM food_logs WHERE food_id=? AND user_id=?", (fid, uid))
        db.execute("UPDATE food_items SET user_id=NULL, author_name='Former member' WHERE food_id=?", (fid,))
    else:
        db.execute("DELETE FROM food_items WHERE food_id=?", (fid,))
    db.commit()
    return jsonify(ok=True)


def macro_targets(u):
    return {"calories": u["calorie_target"], "protein": u["protein_target"], "carbs": u["carb_target"],
            "fat": u["fat_target"], "goal": u["diet_goal"]}


def _food_totals(entries):
    t = {"calories": 0.0, "protein": 0.0, "carbs": 0.0, "fats": 0.0, "macro_coverage": 0}
    complete = 0
    for e in entries:
        t["calories"] += e["calories"]
        if e["protein"] is not None and e["carbs"] is not None and e["fats"] is not None:
            complete += 1
            t["protein"] += e["protein"]
            t["carbs"] += e["carbs"]
            t["fats"] += e["fats"]
    t = {k: round(v, 1) for k, v in t.items()}
    t["macro_coverage"] = round(complete / len(entries), 2) if entries else 1
    return t


def _day_entries(db, uid, day):
    out = []
    for r in db.execute(
        "SELECT fl.log_id, fl.meal_type, fl.servings, fl.log_date, f.food_id, f.food_name, f.serving_description, f.cuisine,"
        " f.calories, f.protein, f.carbohydrates, f.fats FROM food_logs fl JOIN food_items f ON f.food_id=fl.food_id"
        " WHERE fl.user_id=? AND fl.log_date=? ORDER BY fl.log_id", (uid, day)):
        k = r["servings"]
        sc = lambda v: None if v is None else round(v * k, 1)
        out.append({"log_id": r["log_id"], "meal_type": r["meal_type"], "servings": k, "log_date": r["log_date"],
                    "food_id": r["food_id"], "food_name": r["food_name"], "serving_description": r["serving_description"],
                    "cuisine": r["cuisine"], "calories": round(r["calories"] * k), "protein": sc(r["protein"]),
                    "carbs": sc(r["carbohydrates"]), "fats": sc(r["fats"])})
    return out


@app.get("/api/food-logs")
@login_required
def get_food_logs():
    day = parse_date(request.args.get("date"), date.today())
    if day is None:
        return err("Invalid date.")
    entries = _day_entries(get_db(), g.user["user_id"], day.isoformat())
    meals = {m: [e for e in entries if e["meal_type"] == m] for m in MEALS}
    meal_totals = {m: round(sum(e["calories"] for e in v)) for m, v in meals.items()}
    totals = _food_totals(entries)
    target = g.user["calorie_target"]
    return jsonify(date=day.isoformat(), meals=meals, meal_totals=meal_totals, totals=totals, target=target,
                   remaining=round(target - totals["calories"]), targets=macro_targets(g.user))


@app.post("/api/food-logs")
@login_required
def add_food_log():
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("log_date"), date.today())
    meal = d.get("meal_type")
    servings = num(d.get("servings", 1), 0.1, 50)
    if day is None or meal not in MEALS or servings is None:
        return err("Choose a meal, a date and a valid number of servings.")
    db = get_db()
    if not db.execute("SELECT 1 FROM food_items f WHERE f.food_id=? AND " + VISIBLE,
                      (d.get("food_id"), g.user["user_id"])).fetchone():
        return err("Food not found.", 404)
    cur = db.execute("INSERT INTO food_logs (user_id, food_id, log_date, meal_type, servings) VALUES (?,?,?,?,?)",
                     (g.user["user_id"], d["food_id"], day.isoformat(), meal, servings))
    db.commit()
    return jsonify(log_id=cur.lastrowid), 201


@app.put("/api/food-logs/<int:lid>")
@login_required
def update_food_log(lid):
    d = request.get_json(silent=True) or {}
    servings = num(d.get("servings"), 0.1, 50)
    if servings is None:
        return err("Invalid servings.")
    db = get_db()
    cur = db.execute("UPDATE food_logs SET servings=? WHERE log_id=? AND user_id=?", (servings, lid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Entry not found.", 404)


@app.delete("/api/food-logs/<int:lid>")
@login_required
def delete_food_log(lid):
    db = get_db()
    cur = db.execute("DELETE FROM food_logs WHERE log_id=? AND user_id=?", (lid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Entry not found.", 404)


@app.get("/api/food-logs/history")
@login_required
def food_history():
    days = int(num(request.args.get("days", 14), 1, 90) or 14)
    start = (date.today() - timedelta(days=days - 1)).isoformat()
    data = rows(get_db().execute(
        "SELECT fl.log_date AS date, SUM(f.calories*fl.servings) AS calories,"
        " SUM(COALESCE(f.protein,0)*fl.servings) AS protein"
        " FROM food_logs fl JOIN food_items f ON f.food_id=fl.food_id WHERE fl.user_id=? AND fl.log_date>=?"
        " GROUP BY fl.log_date ORDER BY fl.log_date", (g.user["user_id"], start)))
    for r in data:  # rounded here, not in SQL, so the same query works on SQLite and Postgres
        r["calories"] = round(r["calories"] or 0)
        r["protein"] = round(r["protein"] or 0, 1)
    return jsonify(data)


# --------------------------------------------------------------------------- sleep
def _minutes(hhmm):
    try:
        h, m = hhmm.split(":")
        h, m = int(h), int(m)
        if 0 <= h < 24 and 0 <= m < 60:
            return h * 60 + m
    except (ValueError, AttributeError):
        pass
    return None


@app.get("/api/sleep")
@login_required
def list_sleep():
    days = int(num(request.args.get("days", 30), 1, 365) or 30)
    start = (date.today() - timedelta(days=days - 1)).isoformat()
    return jsonify(rows(get_db().execute(
        "SELECT * FROM sleep_logs WHERE user_id=? AND sleep_date>=? ORDER BY sleep_date DESC",
        (g.user["user_id"], start))))


@app.post("/api/sleep")
@login_required
def upsert_sleep():
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("sleep_date"), date.today())
    bed, wake = _minutes(d.get("bedtime")), _minutes(d.get("wake_time"))
    if day is None or bed is None or wake is None:
        return err("Enter a valid date, bedtime and wake-up time (HH:MM).")
    duration = (wake - bed) % (24 * 60)  # handles sleeping past midnight
    if duration == 0:
        return err("Bedtime and wake-up time can't be the same.")
    quality = d.get("quality")
    quality = int(quality) if quality not in (None, "") and 1 <= int(quality) <= 5 else None
    db = get_db()
    db.execute(
        "INSERT INTO sleep_logs (user_id, sleep_date, bedtime, wake_time, duration_min, quality, notes) VALUES (?,?,?,?,?,?,?)"
        " ON CONFLICT(user_id, sleep_date) DO UPDATE SET bedtime=excluded.bedtime, wake_time=excluded.wake_time,"
        " duration_min=excluded.duration_min, quality=excluded.quality, notes=excluded.notes",
        (g.user["user_id"], day.isoformat(), d["bedtime"], d["wake_time"], duration, quality, (d.get("notes") or "").strip()))
    db.commit()
    return jsonify(dict(db.execute("SELECT * FROM sleep_logs WHERE user_id=? AND sleep_date=?",
                                   (g.user["user_id"], day.isoformat())).fetchone())), 201


@app.delete("/api/sleep/<int:sid>")
@login_required
def delete_sleep(sid):
    db = get_db()
    cur = db.execute("DELETE FROM sleep_logs WHERE sleep_id=? AND user_id=?", (sid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Entry not found.", 404)


# --------------------------------------------------------------------------- dashboard
def monday_of(d):
    return d - timedelta(days=d.weekday())


@app.get("/api/dashboard")
@login_required
def dashboard():
    db, uid = get_db(), g.user["user_id"]
    today = date.today()
    wk_start = monday_of(today)

    # --- workouts
    sessions = rows(db.execute(
        "SELECT s.session_id, s.session_date, s.routine_name, COALESCE(SUM(ws.weight*ws.repetitions),0) AS volume,"
        " COUNT(ws.set_id) AS n_sets FROM workout_sessions s LEFT JOIN workout_sets ws ON ws.session_id=s.session_id"
        " WHERE s.user_id=? GROUP BY s.session_id ORDER BY s.session_date DESC, s.session_id DESC", (uid,)))
    this_week = [s for s in sessions if s["session_date"] >= wk_start.isoformat()]
    weekly = []  # last 8 weeks, oldest first
    for i in range(7, -1, -1):
        ws = wk_start - timedelta(weeks=i)
        we = ws + timedelta(days=6)
        inweek = [s for s in sessions if ws.isoformat() <= s["session_date"] <= we.isoformat()]
        weekly.append({"week_start": ws.isoformat(), "sessions": len(inweek),
                       "volume": round(sum(s["volume"] for s in inweek), 1)})
    # gentle streak: consecutive weeks (ending this or last week) with >= 1 session
    streak, check = 0, wk_start
    if not any(s["session_date"] >= wk_start.isoformat() for s in sessions):
        check = wk_start - timedelta(weeks=1)  # this week isn't over yet; don't break the streak
    while any(check.isoformat() <= s["session_date"] <= (check + timedelta(days=6)).isoformat() for s in sessions):
        streak += 1
        check -= timedelta(weeks=1)

    # --- strength: PRs across exercises
    prs = rows(db.execute(
        "SELECT e.exercise_id, e.exercise_name, MAX(ws.weight) AS max_weight FROM workout_sets ws"
        " JOIN workout_sessions s ON s.session_id=ws.session_id JOIN exercises e ON e.exercise_id=ws.exercise_id"
        " WHERE s.user_id=? AND ws.weight>0 GROUP BY e.exercise_id ORDER BY max_weight DESC LIMIT 6", (uid,)))
    for p in prs:
        p["date"] = db.execute(
            "SELECT s.session_date FROM workout_sets ws JOIN workout_sessions s ON s.session_id=ws.session_id"
            " WHERE s.user_id=? AND ws.exercise_id=? AND ws.weight=? ORDER BY s.session_date LIMIT 1",
            (uid, p["exercise_id"], p["max_weight"])).fetchone()[0]

    # --- nutrition today
    entries = _day_entries(db, uid, today.isoformat())
    totals = _food_totals(entries)

    # --- sleep
    sl = rows(db.execute("SELECT sleep_date, duration_min FROM sleep_logs WHERE user_id=? ORDER BY sleep_date DESC", (uid,)))
    last7 = [s["duration_min"] for s in sl if s["sleep_date"] > (today - timedelta(days=7)).isoformat()]
    prev7 = [s["duration_min"] for s in sl
             if (today - timedelta(days=14)).isoformat() < s["sleep_date"] <= (today - timedelta(days=7)).isoformat()]
    avg = lambda a: round(sum(a) / len(a), 1) if a else None
    sleep = {"avg_min_7d": avg(last7), "avg_min_prev_7d": avg(prev7), "nights_logged_7d": len(last7),
             "target_h": g.user["sleep_target_h"]}

    # --- insights: derived only from logged data; correlation is never presented as causation
    insights = []
    m_start = today.replace(day=1)
    pm_end = m_start - timedelta(days=1)
    pm_start = pm_end.replace(day=1)
    b3_now = big3(db, uid)
    b3_prev = {x["lift"]: x["est_1rm"] for x in big3(db, uid, before=(today - timedelta(days=30)).isoformat())["lifts"]}
    for x in b3_now["lifts"]:
        prev = b3_prev.get(x["lift"])
        if x["est_1rm"] and prev and x["est_1rm"] - prev >= 1:
            insights.append(f"Your estimated {x['lift'].lower()} 1RM is {x['est_1rm'] - prev:.1f} {g.user['weight_unit']} higher than 30 days ago.")
    if this_week:
        goal = g.user["weekly_goal"]
        insights.append(f"You've logged {len(this_week)} session{'s' if len(this_week) != 1 else ''} this week"
                        f" (your goal is {goal}).")
    if entries:
        diff = totals["calories"] - g.user["calorie_target"]
        insights.append(f"Today you've logged {round(totals['calories'])} kcal, "
                        f"{abs(round(diff))} kcal {'over' if diff > 0 else 'under'} your target (values are estimates).")
    if entries and g.user["protein_target"] and totals["macro_coverage"] >= 0.5:
        insights.append(f"Protein logged today: {round(totals['protein'])} g of your {g.user['protein_target']} g target.")
    if sleep["avg_min_7d"] and sleep["avg_min_prev_7d"]:
        d_ = sleep["avg_min_7d"] - sleep["avg_min_prev_7d"]
        if abs(d_) >= 15:
            insights.append(f"Your logged sleep averaged {abs(d_) / 60:.1f} h {'more' if d_ > 0 else 'less'} per night than the week before.")
    if not insights:
        insights.append("Log a workout, a meal or a night's sleep and insights built from your own data will appear here.")

    return jsonify(
        today=today.isoformat(),
        workouts={"this_week": len(this_week), "weekly_goal": g.user["weekly_goal"], "recent": sessions[:5],
                  "weekly": weekly, "streak_weeks": streak, "total_sessions": len(sessions),
                  "this_week_volume": round(sum(s["volume"] for s in this_week), 1)},
        strength={"prs": prs, "big3": b3_now},
        nutrition={"totals": totals, "target": g.user["calorie_target"], "targets": macro_targets(g.user),
                   "remaining": round(g.user["calorie_target"] - totals["calories"])},
        sleep=sleep, insights=insights, weight_unit=g.user["weight_unit"],
    )


# --------------------------------------------------------------------------- partner store (mock)
@app.get("/api/partner")
def partner():
    return jsonify(
        status="PROPOSED CONCEPT",
        disclaimer=("Gymshark is shown here as a proposed / mock partner for an academic capstone prototype. "
                    "No partnership exists, Gymshark has not approved this section, and FITPULSE10 is NOT an active discount code. "
                    "Product links open the real Gymshark website for reference only; prices, stock and colours are set by Gymshark."),
        brand="Gymshark", official_store="https://www.gymshark.com", promo_code="FITPULSE10",
        promo_text="Member perk idea: 10% off", products=seed_data.MOCK_PRODUCTS)


# --------------------------------------------------------------------------- account security (release 2)
LOCK_AFTER_FAILS, LOCK_MINUTES = 5, 15


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


@app.post("/api/auth/reset")
def reset_password():
    """Forgot password: email + the recovery code shown at sign-up. A new recovery code is issued after a reset."""
    d = request.get_json(silent=True) or {}
    email = (d.get("email") or "").strip().lower()
    new_pw = d.get("new_password") or ""
    if len(new_pw) < 8:
        return err("Choose a new password of at least 8 characters.")
    db = get_db()
    u = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if u and u["reset_locked_until"] and u["reset_locked_until"] > _now().isoformat():
        return err("Too many attempts. Please wait a few minutes and try again.", 429)
    ok = bool(u and u["recovery_hash"] and check_password_hash(u["recovery_hash"], norm_code(d.get("recovery_code"))))
    if not ok:
        if u:
            fails = (u["reset_fail"] or 0) + 1
            lock = (_now() + timedelta(minutes=LOCK_MINUTES)).isoformat() if fails >= LOCK_AFTER_FAILS else None
            db.execute("UPDATE users SET reset_fail=?, reset_locked_until=? WHERE user_id=?",
                       (0 if lock else fails, lock, u["user_id"]))
            db.commit()
        return err("That email and recovery code don't match.", 401)
    code = new_recovery_code()
    db.execute("UPDATE users SET password_hash=?, token_version=token_version+1, reset_fail=0, reset_locked_until=NULL,"
               " recovery_hash=? WHERE user_id=?",
               (generate_password_hash(new_pw), generate_password_hash(norm_code(code)), u["user_id"]))
    db.commit()
    u = db.execute("SELECT * FROM users WHERE user_id=?", (u["user_id"],)).fetchone()
    return jsonify(token=make_token(u["user_id"], u["token_version"]), user=public_user(u), recovery_code=code)


@app.post("/api/me/password")
@login_required
def change_password():
    d = request.get_json(silent=True) or {}
    if not check_password_hash(g.user["password_hash"], d.get("current_password") or ""):
        return err("Your current password is incorrect.", 403)
    new_pw = d.get("new_password") or ""
    if len(new_pw) < 8:
        return err("Choose a new password of at least 8 characters.")
    db = get_db()
    db.execute("UPDATE users SET password_hash=?, token_version=token_version+1 WHERE user_id=?",
               (generate_password_hash(new_pw), g.user["user_id"]))
    db.commit()
    u = db.execute("SELECT * FROM users WHERE user_id=?", (g.user["user_id"],)).fetchone()
    return jsonify(token=make_token(u["user_id"], u["token_version"]), user=public_user(u))


@app.post("/api/me/recovery-code")
@login_required
def regenerate_recovery_code():
    d = request.get_json(silent=True) or {}
    if not check_password_hash(g.user["password_hash"], d.get("password") or ""):
        return err("Your password is incorrect.", 403)
    code = new_recovery_code()
    db = get_db()
    db.execute("UPDATE users SET recovery_hash=? WHERE user_id=?", (generate_password_hash(norm_code(code)), g.user["user_id"]))
    db.commit()
    return jsonify(recovery_code=code)


# --------------------------------------------------------------------------- water, creatine, body weight, today
def water_target(u):
    if u["water_target_ml"]:
        return u["water_target_ml"]
    goal = u["diet_goal"] or "maintain"
    if u["weight_kg"]:
        return int(min(4500, max(2000, round(u["weight_kg"] * WATER_ML_PER_KG[goal] / 250) * 250)))
    return {"cut": 3000, "maintain": 2000, "bulk": 4000}[goal]


def _day_arg(default=None):
    day = parse_date(request.args.get("date") or (request.get_json(silent=True) or {}).get("log_date"), default or date.today())
    return day


@app.get("/api/water")
@login_required
def get_water():
    day = _day_arg()
    if day is None:
        return err("Invalid date.")
    ents = rows(get_db().execute("SELECT water_id, amount_ml FROM water_logs WHERE user_id=? AND log_date=? ORDER BY water_id",
                                 (g.user["user_id"], day.isoformat())))
    return jsonify(date=day.isoformat(), entries=ents, total_ml=sum(e["amount_ml"] for e in ents), target_ml=water_target(g.user))


@app.post("/api/water")
@login_required
def add_water():
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("log_date"), date.today())
    ml = num(d.get("amount_ml"), 10, 2000)
    if day is None or ml is None:
        return err("Enter an amount between 10 and 2000 ml.")
    db = get_db()
    cur = db.execute("INSERT INTO water_logs (user_id, log_date, amount_ml) VALUES (?,?,?)", (g.user["user_id"], day.isoformat(), int(ml)))
    db.commit()
    return jsonify(water_id=cur.lastrowid), 201


@app.delete("/api/water/<int:wid>")
@login_required
def del_water(wid):
    db = get_db()
    cur = db.execute("DELETE FROM water_logs WHERE water_id=? AND user_id=?", (wid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Entry not found.", 404)


CAFFEINE_DEFAULT_LIMIT_MG = 400   # the usual guideline for healthy adults
CAFFEINE_PRESETS = [   # typical amounts; real products vary, so the person can always type their own number
    {"name": "Espresso shot", "detail": "30 ml", "mg": 63}, {"name": "Brewed coffee", "detail": "240 ml cup", "mg": 95},
    {"name": "Instant coffee", "detail": "240 ml cup", "mg": 62}, {"name": "Black tea", "detail": "240 ml cup", "mg": 47},
    {"name": "Green tea", "detail": "240 ml cup", "mg": 28}, {"name": "Cola", "detail": "330 ml can", "mg": 34},
    {"name": "Energy drink", "detail": "250 ml can", "mg": 80}, {"name": "Pre-workout", "detail": "1 scoop (check the label)", "mg": 200},
]


def caffeine_limit(u):
    return u["caffeine_limit_mg"] or CAFFEINE_DEFAULT_LIMIT_MG


@app.get("/api/caffeine")
@login_required
def get_caffeine():
    day = _day_arg()
    if day is None:
        return err("Invalid date.")
    ents = rows(get_db().execute("SELECT caffeine_id, amount_mg, source FROM caffeine_logs WHERE user_id=? AND log_date=? ORDER BY caffeine_id",
                                 (g.user["user_id"], day.isoformat())))
    return jsonify(date=day.isoformat(), entries=ents, total_mg=sum(e["amount_mg"] for e in ents),
                   limit_mg=caffeine_limit(g.user), presets=CAFFEINE_PRESETS)


@app.post("/api/caffeine")
@login_required
def add_caffeine():
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("log_date"), date.today())
    mg = num(d.get("amount_mg"), 1, 1000)
    source = " ".join(str(d.get("source") or "").split())[:40] or "Caffeine"
    if day is None or mg is None:
        return err("Enter an amount between 1 and 1000 mg.")
    db = get_db()
    cur = db.execute("INSERT INTO caffeine_logs (user_id, log_date, amount_mg, source, logged_at) VALUES (?,?,?,?,?)",
                     (g.user["user_id"], day.isoformat(), int(mg), source, _now().isoformat()))
    db.commit()
    return jsonify(caffeine_id=cur.lastrowid), 201


@app.delete("/api/caffeine/<int:cid>")
@login_required
def del_caffeine(cid):
    db = get_db()
    cur = db.execute("DELETE FROM caffeine_logs WHERE caffeine_id=? AND user_id=?", (cid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Entry not found.", 404)


@app.post("/api/creatine")
@login_required
def log_creatine():
    """Tick / untick today's creatine dose (opt-in feature)."""
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("log_date"), date.today())
    if day is None:
        return err("Invalid date.")
    if not g.user["creatine_opt"]:
        return err("Turn on the creatine tracker in Settings first.", 409)
    db = get_db()
    if d.get("taken", True):
        db.execute("INSERT INTO creatine_logs (user_id, log_date, grams) VALUES (?,?,?)"
                   " ON CONFLICT(user_id, log_date) DO UPDATE SET grams=excluded.grams",
                   (g.user["user_id"], day.isoformat(), g.user["creatine_dose_g"] or CREATINE_DEFAULT_G))
    else:
        db.execute("DELETE FROM creatine_logs WHERE user_id=? AND log_date=?", (g.user["user_id"], day.isoformat()))
    db.commit()
    return jsonify(ok=True)


def weight_trend(entries, goal):
    """kg per week from a straight-line fit over the last 28 days (needs >= 3 entries spanning >= 7 days)."""
    if not entries:
        return None
    latest = entries[-1]
    last_day = parse_date(latest["log_date"])
    recent = [e for e in entries if (last_day - parse_date(e["log_date"])).days <= 28]
    out = {"latest_kg": latest["weight_kg"], "latest_date": latest["log_date"], "weekly_change_kg": None, "note": None,
           "avg_7d": None}
    last7 = [e["weight_kg"] for e in entries if (last_day - parse_date(e["log_date"])).days <= 6]
    out["avg_7d"] = round(sum(last7) / len(last7), 1) if last7 else None
    xs = [(parse_date(e["log_date"]) - parse_date(recent[0]["log_date"])).days for e in recent]
    if len(recent) >= 3 and max(xs) >= 7:
        mx, my = sum(xs) / len(xs), sum(e["weight_kg"] for e in recent) / len(recent)
        var = sum((x - mx) ** 2 for x in xs)
        slope = sum((x - mx) * (e["weight_kg"] - my) for x, e in zip(xs, recent)) / var if var else 0
        wk = round(slope * 7, 2)
        out["weekly_change_kg"] = wk
        pct = wk / latest["weight_kg"] * 100
        if goal == "bulk":
            out["note"] = ("Gaining about 0.25-0.5% of body weight a week is a commonly suggested lean-bulk pace. "
                           + ("You're below that range." if pct < 0.1 else "You're in that range." if pct <= 0.5
                              else "That's faster than usual, so more of it is likely to be fat."))
        elif goal == "cut":
            out["note"] = ("Losing about 0.5-1% of body weight a week is a commonly suggested pace. "
                           + ("You're not losing weight yet." if pct > -0.1 else "You're below that range." if pct > -0.5
                              else "You're in that range." if pct >= -1 else "That's faster than usual; consider a smaller deficit."))
        else:
            out["note"] = "Your weight is roughly steady." if abs(pct) < 0.25 else "Your weight is drifting from steady."
    return out


@app.get("/api/weight")
@login_required
def list_weight():
    days = int(num(request.args.get("days", 120), 7, 3650) or 120)
    start = (date.today() - timedelta(days=days)).isoformat()
    ents = rows(get_db().execute("SELECT weight_id, log_date, weight_kg, note FROM weight_logs WHERE user_id=? AND log_date>=?"
                                 " ORDER BY log_date", (g.user["user_id"], start)))
    return jsonify(entries=ents, trend=weight_trend(ents, g.user["diet_goal"]), goal=g.user["diet_goal"])


@app.post("/api/weight")
@login_required
def add_weight():
    d = request.get_json(silent=True) or {}
    day = parse_date(d.get("log_date"), date.today())
    kg = num(d.get("weight_kg"), 20, 400)
    if day is None or kg is None:
        return err("Enter a valid date and weight.")
    db, uid = get_db(), g.user["user_id"]
    db.execute("INSERT INTO weight_logs (user_id, log_date, weight_kg, note) VALUES (?,?,?,?)"
               " ON CONFLICT(user_id, log_date) DO UPDATE SET weight_kg=excluded.weight_kg, note=excluded.note",
               (uid, day.isoformat(), round(kg, 2), (d.get("note") or "").strip()[:200]))
    newest = db.execute("SELECT log_date, weight_kg FROM weight_logs WHERE user_id=? ORDER BY log_date DESC LIMIT 1", (uid,)).fetchone()
    db.execute("UPDATE users SET weight_kg=? WHERE user_id=?", (newest["weight_kg"], uid))  # keep the profile weight current
    db.commit()
    return jsonify(ok=True), 201


@app.delete("/api/weight/<int:wid>")
@login_required
def del_weight(wid):
    db = get_db()
    cur = db.execute("DELETE FROM weight_logs WHERE weight_id=? AND user_id=?", (wid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Entry not found.", 404)


@app.get("/api/today")
@login_required
def today_summary():
    """Everything the 'Today' checklist needs in one request."""
    db, uid = get_db(), g.user["user_id"]
    day = (parse_date(request.args.get("date"), date.today()) or date.today()).isoformat()
    water = db.execute("SELECT COALESCE(SUM(amount_ml),0) AS t FROM water_logs WHERE user_id=? AND log_date=?", (uid, day)).fetchone()["t"]
    caffeine = db.execute("SELECT COALESCE(SUM(amount_mg),0) AS t FROM caffeine_logs WHERE user_id=? AND log_date=?", (uid, day)).fetchone()["t"]
    creatine = db.execute("SELECT 1 FROM creatine_logs WHERE user_id=? AND log_date=?", (uid, day)).fetchone()
    wlog = db.execute("SELECT weight_kg FROM weight_logs WHERE user_id=? AND log_date=?", (uid, day)).fetchone()
    meals = [r[0] for r in db.execute("SELECT DISTINCT meal_type FROM food_logs WHERE user_id=? AND log_date=?", (uid, day))]
    sess = db.execute("SELECT COUNT(*) FROM workout_sessions WHERE user_id=? AND session_date=?", (uid, day)).fetchone()[0]
    sleep = db.execute("SELECT 1 FROM sleep_logs WHERE user_id=? AND sleep_date=?", (uid, day)).fetchone()
    return jsonify(date=day, water={"total_ml": int(water), "target_ml": water_target(g.user)},
                   caffeine={"total_mg": int(caffeine), "limit_mg": caffeine_limit(g.user)},
                   creatine={"opt_in": bool(g.user["creatine_opt"]), "dose_g": g.user["creatine_dose_g"] or CREATINE_DEFAULT_G,
                             "taken": bool(creatine)},
                   weight={"today_kg": wlog["weight_kg"] if wlog else None, "profile_kg": g.user["weight_kg"]},
                   meals_logged=sorted(meals, key=MEALS.index), workouts=int(sess), sleep_logged=bool(sleep))


# --------------------------------------------------------------------------- workout split templates
@app.get("/api/splits")
@login_required
def list_splits():
    return jsonify([{"key": k, "label": v["label"], "days": [{"name": n, "muscles": [m for m, _ in slots]} for n, slots in v["days"]]}
                    for k, v in seed_data.SPLITS.items()])


def _pick_exercises(db, slots, equipment, strict, used):
    chosen = []
    for muscle, count in slots:
        lib = db.execute("SELECT exercise_id, exercise_name, equipment FROM exercises WHERE muscle_group=? AND user_id IS NULL"
                         " ORDER BY exercise_id", (muscle,)).fetchall()
        lib = [e for e in lib if e["exercise_id"] not in used]
        pref = [e for e in lib if e["equipment"] in equipment] if equipment else lib
        rest = [] if (strict and equipment) else [e for e in lib if e not in pref]
        for i, e in enumerate((pref + rest)[:count]):
            used.add(e["exercise_id"])
            chosen.append((e["exercise_id"], 4 if not chosen else 3, 6 if not chosen else (8 if i == 0 else 12)))
    return chosen


@app.post("/api/routines/from-template")
@login_required
def routines_from_template():
    """Create routines from a split (Push/Pull/Legs, Upper/Lower, Bro split) or a custom muscle + equipment pick.
    Adds new routines only; existing routines are never touched."""
    d = request.get_json(silent=True) or {}
    equipment = [e for e in (d.get("equipment") or []) if isinstance(e, str)][:8]
    strict = bool(d.get("strict"))
    key = d.get("split")
    db, uid = get_db(), g.user["user_id"]
    if key == "custom":
        muscles = [m for m in (d.get("muscles") or []) if isinstance(m, str)][:6]
        per = int(num(d.get("per_muscle", 3), 1, 8) or 3)
        name = (d.get("name") or "").strip() or " + ".join(muscles)
        if not muscles:
            return err("Pick at least one muscle group.")
        days = [(name[:60], [(m, per) for m in muscles])]
    elif key in seed_data.SPLITS:
        wanted = set(d.get("days") or [n for n, _ in seed_data.SPLITS[key]["days"]])
        days = [(n, s) for n, s in seed_data.SPLITS[key]["days"] if n in wanted]
        if not days:
            return err("Pick at least one day.")
    else:
        return err("Unknown split.")
    existing = {r[0].lower() for r in db.execute("SELECT routine_name FROM routines WHERE user_id=?", (uid,))}
    made = []
    for dname, slots in days:
        items = _pick_exercises(db, slots, equipment, strict, set())
        if not items:
            continue
        final, n = dname, 2
        while final.lower() in existing:
            final, n = f"{dname} ({n})", n + 1
        existing.add(final.lower())
        rid = db.execute("INSERT INTO routines (user_id, routine_name) VALUES (?,?)", (uid, final)).lastrowid
        for pos, (eid, sets, reps) in enumerate(items):
            db.execute("INSERT INTO routine_exercises (routine_id, exercise_id, position, target_sets, target_reps) VALUES (?,?,?,?,?)",
                       (rid, eid, pos, sets, reps))
        made.append({"routine_id": rid, "routine_name": final, "exercises": len(items)})
    if not made:
        return err("No exercises matched. Try a different equipment choice or turn off 'only this equipment'.")
    db.commit()
    return jsonify(created=made), 201


# --------------------------------------------------------------------------- powerlifting big 3
def big3(db, uid, before=None):
    """Best estimated 1RM (Epley, sets of 1-12 reps) for squat, bench and deadlift."""
    out, total, complete = [], 0.0, True
    for label, ename in seed_data.BIG3:
        sql = ("SELECT ws.weight, ws.repetitions, s.session_date FROM workout_sets ws"
               " JOIN workout_sessions s ON s.session_id=ws.session_id JOIN exercises e ON e.exercise_id=ws.exercise_id"
               " WHERE s.user_id=? AND e.exercise_name=? AND e.user_id IS NULL AND ws.weight>0 AND ws.repetitions<=12")
        args = [uid, ename]
        if before:
            sql += " AND s.session_date<?"
            args.append(before)
        sets = db.execute(sql, args).fetchall()
        if not sets:
            out.append({"lift": label, "exercise": ename, "est_1rm": None})
            complete = False
            continue
        best = max(sets, key=lambda r: (epley(r["weight"], r["repetitions"]), r["session_date"]))
        heavy = max(sets, key=lambda r: (r["weight"], r["session_date"]))
        e1 = round(epley(best["weight"], best["repetitions"]), 1)
        total += e1
        out.append({"lift": label, "exercise": ename, "est_1rm": e1,
                    "from": {"weight": best["weight"], "reps": best["repetitions"], "date": best["session_date"]},
                    "heaviest": {"weight": heavy["weight"], "reps": heavy["repetitions"], "date": heavy["session_date"]}})
    return {"lifts": out, "total": round(total, 1) if complete else None}


@app.get("/api/prs/big3")
@login_required
def prs_big3():
    return jsonify(big3(get_db(), g.user["user_id"]))


# --------------------------------------------------------------------------- misc
@app.get("/api/health")
def health():
    return jsonify(ok=True)


@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.after_request
def _headers(resp):
    if request.path in ("/sw.js", "/manifest.webmanifest", "/", "/index.html"):
        resp.headers["Cache-Control"] = "no-cache"
    if request.path == "/sw.js":
        resp.headers["Service-Worker-Allowed"] = "/"
    return resp


@app.errorhandler(404)
def not_found(e):
    if request.path.startswith("/api/"):
        return err("Not found", 404)
    return send_from_directory(app.static_folder, "index.html")


_ready = False


def _setup():
    global _ready
    init_db()
    _ready = True


@app.before_request
def _ensure_db():
    """On Postgres, set up tables lazily on the first request so a setup problem is reported, not a crashed import."""
    if _ready or not dbm.USE_PG:
        return None
    try:
        _setup()
    except Exception:
        import traceback
        traceback.print_exc()  # full details go to the Vercel logs
        return err("Database setup failed. Check the Vercel logs.", 500)
    return None


if not dbm.USE_PG:
    _setup()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", 5000)), debug=os.environ.get("FLASK_DEBUG") == "1")
