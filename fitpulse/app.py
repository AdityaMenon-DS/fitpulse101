"""FitPulse backend: Flask + SQLite.

Run:  python app.py        -> http://127.0.0.1:5000
Env:  FITPULSE_DB (local SQLite path), FITPULSE_SECRET (token signing key),
      DATABASE_URL (Postgres connection string; when set, Postgres is used instead of SQLite - this is what Vercel uses)
"""
import os
import secrets
from datetime import date, datetime, timedelta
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
MEALS = ("breakfast", "lunch", "dinner", "snacks")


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
]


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
        if dbm.USE_PG:
            have = {r["column_name"] for r in db.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='users'")}
        else:
            have = {r[1] for r in db.execute("PRAGMA table_info(users)")}
        for col, ddl in NEW_USER_COLS:
            if col not in have:
                db.execute(f"ALTER TABLE users ADD COLUMN {col} {dbm.pg_schema(ddl) if dbm.USE_PG else ddl}")
        if db.execute("SELECT COUNT(*) FROM exercises WHERE user_id IS NULL").fetchone()[0] == 0:
            db.executemany(
                "INSERT INTO exercises (exercise_name, muscle_group, equipment) VALUES (?,?,?)",
                seed_data.EXERCISES,
            )
        if not dbm.USE_PG:  # migration for SQLite databases created before video support
            if "video_id" not in [r[1] for r in db.execute("PRAGMA table_info(exercises)")]:
                db.execute("ALTER TABLE exercises ADD COLUMN video_id TEXT")
        if db.execute("SELECT COUNT(*) FROM exercises WHERE user_id IS NULL AND video_id IS NULL").fetchone()[0]:
            for name, vid in seed_data.VIDEOS.items():
                db.execute("UPDATE exercises SET video_id=? WHERE exercise_name=? AND user_id IS NULL", (vid, name))
        if db.execute("SELECT COUNT(*) FROM food_items WHERE user_id IS NULL").fetchone()[0] == 0:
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


def make_token(user_id):
    return _serializer().dumps({"uid": user_id})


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
    cur = db.execute(
        "INSERT INTO users (name,email,password_hash,calorie_target) VALUES (?,?,?,?)",
        (name, email, generate_password_hash(pw), target),
    )
    uid = cur.lastrowid
    # Starter routines so the routine builder is not empty
    starters = {
        "Push": ["Barbell Bench Press", "Overhead Press", "Incline Dumbbell Press", "Lateral Raise", "Triceps Pushdown"],
        "Pull": ["Deadlift", "Pull-Up", "Barbell Row", "Face Pull", "Barbell Curl"],
        "Legs": ["Barbell Back Squat", "Romanian Deadlift", "Leg Press", "Lying Leg Curl", "Standing Calf Raise"],
    }
    for rname, exs in starters.items():
        rid = db.execute("INSERT INTO routines (user_id, routine_name) VALUES (?,?)", (uid, rname)).lastrowid
        for pos, ename in enumerate(exs):
            ex = db.execute("SELECT exercise_id FROM exercises WHERE exercise_name=? AND user_id IS NULL", (ename,)).fetchone()
            if ex:
                db.execute(
                    "INSERT INTO routine_exercises (routine_id, exercise_id, position, target_sets, target_reps) VALUES (?,?,?,?,?)",
                    (rid, ex["exercise_id"], pos, 3, 8 if pos == 0 else 10),
                )
    db.commit()
    user = db.execute("SELECT * FROM users WHERE user_id=?", (uid,)).fetchone()
    return jsonify(token=make_token(uid), user=public_user(user)), 201


@app.post("/api/auth/login")
def login():
    d = request.get_json(silent=True) or {}
    email = (d.get("email") or "").strip().lower()
    user = get_db().execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if not user or not check_password_hash(user["password_hash"], d.get("password") or ""):
        return err("Incorrect email or password.", 401)
    return jsonify(token=make_token(user["user_id"]), user=public_user(user))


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
    sex = d.get("sex", u["sex"]) or None
    activity = d.get("activity", u["activity"]) or None
    diet_goal = d.get("diet_goal", u["diet_goal"]) or None
    if sex not in (None, "male", "female", "other") or diet_goal not in (None, "cut", "maintain", "bulk") \
            or activity not in (None, *ACTIVITY):
        return err("Choose valid options for sex, training level and goal.")
    db = get_db()
    db.execute(
        "UPDATE users SET name=?, calorie_target=?, sleep_target_h=?, weekly_goal=?, weight_unit=?,"
        " sex=?, age=?, height_cm=?, weight_kg=?, activity=?, diet_goal=?, protein_target=?, carb_target=?, fat_target=?"
        " WHERE user_id=?",
        (name, int(target), sleep_t, int(goal), unit, sex, age, height, weight, activity, diet_goal, p_t, c_t, f_t,
         u["user_id"]),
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
    weekly = round((kcal - tdee) * 7 / 7700, 2)  # rule of thumb: ~7700 kcal per kg of body weight
    return {
        "bmr": round(bmr), "tdee": round(tdee), "calories": int(kcal), "protein": int(protein), "carbs": int(carbs),
        "fat": int(fat), "protein_per_kg": protein_per_kg, "est_weekly_change_kg": weekly, "bmi": round(bmi, 1),
        "goal": goal, "notes": notes,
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
    out["custom_exercises"] = rows(db.execute("SELECT * FROM exercises WHERE user_id=?", (uid,)))
    out["sleep_logs"] = rows(db.execute("SELECT * FROM sleep_logs WHERE user_id=?", (uid,)))
    return jsonify(out)


@app.delete("/api/me")
@login_required
def delete_me():
    """Data control: permanently delete the account and all its data."""
    db = get_db()
    db.execute("DELETE FROM users WHERE user_id=?", (g.user["user_id"],))
    db.commit()
    return jsonify(ok=True)


# --------------------------------------------------------------------------- exercises
@app.get("/api/exercises")
@login_required
def list_exercises():
    q = (request.args.get("q") or "").strip()
    muscle = (request.args.get("muscle") or "").strip()
    equip = (request.args.get("equipment") or "").strip()
    sql = "SELECT * FROM exercises WHERE (user_id IS NULL OR user_id=?)"
    args = [g.user["user_id"]]
    if q:
        sql += " AND exercise_name LIKE ?"
        args.append(f"%{q}%")
    if muscle:
        sql += " AND muscle_group=?"
        args.append(muscle)
    if equip:
        sql += " AND equipment=?"
        args.append(equip)
    sql += " ORDER BY muscle_group, exercise_name"
    db = get_db()
    data = rows(db.execute(sql, args))
    meta = {
        "muscles": [r[0] for r in db.execute("SELECT DISTINCT muscle_group FROM exercises ORDER BY 1")],
        "equipment": [r[0] for r in db.execute("SELECT DISTINCT equipment FROM exercises ORDER BY 1")],
    }
    return jsonify(items=data, **meta)


@app.post("/api/exercises")
@login_required
def add_exercise():
    d = request.get_json(silent=True) or {}
    name = (d.get("exercise_name") or "").strip()
    muscle = (d.get("muscle_group") or "").strip()
    equip = (d.get("equipment") or "").strip()
    if not (name and muscle and equip):
        return err("Name, muscle group and equipment are required.")
    db = get_db()
    try:
        cur = db.execute(
            "INSERT INTO exercises (exercise_name, muscle_group, equipment, user_id) VALUES (?,?,?,?)",
            (name, muscle, equip, g.user["user_id"]),
        )
    except dbm.IntegrityError:
        return err("You already have an exercise with that name.", 409)
    db.commit()
    return jsonify(exercise_id=cur.lastrowid, exercise_name=name, muscle_group=muscle, equipment=equip), 201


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
        if not db.execute("SELECT 1 FROM exercises WHERE exercise_id=? AND (user_id IS NULL OR user_id=?)",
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
        if not db.execute("SELECT 1 FROM exercises WHERE exercise_id=? AND (user_id IS NULL OR user_id=?)",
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
    ss = db.execute("SELECT * FROM workout_sessions WHERE user_id=? ORDER BY session_date DESC, session_id DESC LIMIT ?",
                    (g.user["user_id"], limit)).fetchall()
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
    ex = db.execute("SELECT * FROM exercises WHERE exercise_id=? AND (user_id IS NULL OR user_id=?)",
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
@app.get("/api/foods")
@login_required
def search_foods():
    q = (request.args.get("q") or "").strip()
    cuisine = (request.args.get("cuisine") or "").strip()
    sql = "SELECT * FROM food_items WHERE (user_id IS NULL OR user_id=?)"
    args = [g.user["user_id"]]
    if q:
        sql += " AND food_name LIKE ?"
        args.append(f"%{q}%")
    if cuisine:
        if cuisine == "Custom":
            sql += " AND user_id IS NOT NULL"
        else:
            sql += " AND cuisine=?"
            args.append(cuisine)
    sql += " ORDER BY (user_id IS NULL), cuisine, food_name LIMIT 200"
    db = get_db()
    cuisines = [r[0] for r in db.execute("SELECT DISTINCT cuisine FROM food_items WHERE user_id IS NULL ORDER BY 1")]
    return jsonify(items=rows(db.execute(sql, args)), cuisines=cuisines)


@app.post("/api/foods")
@login_required
def add_food():
    d = request.get_json(silent=True) or {}
    name = (d.get("food_name") or "").strip()
    serving = (d.get("serving_description") or "").strip()
    cal = num(d.get("calories"), 0, 5000)
    if not name or not serving or cal is None:
        return err("Name, serving size and calories are required.")
    vals = [num(d.get(k), 0, 1000) if d.get(k) not in (None, "") else None for k in ("protein", "carbohydrates", "fats")]
    db = get_db()
    cur = db.execute(
        "INSERT INTO food_items (food_name, cuisine, serving_description, calories, protein, carbohydrates, fats, user_id)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (name, (d.get("cuisine") or "Custom").strip() or "Custom", serving, cal, *vals, g.user["user_id"]))
    db.commit()
    return jsonify(dict(db.execute("SELECT * FROM food_items WHERE food_id=?", (cur.lastrowid,)).fetchone())), 201


@app.delete("/api/foods/<int:fid>")
@login_required
def delete_food(fid):
    db = get_db()
    cur = db.execute("DELETE FROM food_items WHERE food_id=? AND user_id=?", (fid, g.user["user_id"]))
    db.commit()
    return jsonify(ok=True) if cur.rowcount else err("Custom food not found.", 404)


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
    if not db.execute("SELECT 1 FROM food_items WHERE food_id=? AND (user_id IS NULL OR user_id=?)",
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
    vol_by_ex = db.execute(
        "SELECT e.exercise_id, e.exercise_name,"
        " SUM(CASE WHEN s.session_date>=? THEN ws.weight*ws.repetitions ELSE 0 END) AS this_m,"
        " SUM(CASE WHEN s.session_date>=? AND s.session_date<=? THEN ws.weight*ws.repetitions ELSE 0 END) AS last_m"
        " FROM workout_sets ws JOIN workout_sessions s ON s.session_id=ws.session_id"
        " JOIN exercises e ON e.exercise_id=ws.exercise_id WHERE s.user_id=? GROUP BY e.exercise_id",
        (m_start.isoformat(), pm_start.isoformat(), pm_end.isoformat(), uid)).fetchall()
    for r in sorted(vol_by_ex, key=lambda r: -(r["this_m"] or 0))[:3]:
        if r["this_m"] and r["last_m"]:
            ch = (r["this_m"] - r["last_m"]) / r["last_m"] * 100
            if abs(ch) >= 5:
                insights.append(f"Your logged {r['exercise_name']} volume {'increased' if ch > 0 else 'decreased'} "
                                f"{abs(ch):.0f}% this month compared with last month.")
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
        strength={"prs": prs},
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
