"""Tests for release 2 features. Run:  python -m unittest test_release2 -v"""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import date, timedelta

_tmp = tempfile.mkdtemp()
os.environ.setdefault("FITPULSE_DB", os.path.join(_tmp, "test2.db"))
os.environ.setdefault("FITPULSE_SECRET", "test-secret")

import app as fp  # noqa: E402

C = fp.app.test_client()
_n = [0]


def make_user(name="Tester"):
    _n[0] += 1
    email = f"r2user{_n[0]}_{os.getpid()}@example.com"
    r = C.post("/api/auth/register", json={"name": name, "email": email, "password": "password123"})
    assert r.status_code == 201, r.json
    return {"h": {"Authorization": "Bearer " + r.json["token"]}, "email": email, "code": r.json["recovery_code"], "name": name}


def call(u, method, url, body=None):
    return getattr(C, method)(url, json=body, headers=u["h"])


class Release2(unittest.TestCase):
    def test_water_and_creatine(self):
        u = make_user()
        self.assertEqual(call(u, "get", "/api/water").json["target_ml"], 2000)  # default (maintain)
        r = call(u, "post", "/api/water", {"amount_ml": 500})
        self.assertEqual(r.status_code, 201)
        call(u, "post", "/api/water", {"amount_ml": 250})
        w = call(u, "get", "/api/water").json
        self.assertEqual(w["total_ml"], 750)
        self.assertEqual(call(u, "post", "/api/water", {"amount_ml": 99999}).status_code, 400)
        call(u, "delete", f"/api/water/{w['entries'][0]['water_id']}")
        self.assertEqual(call(u, "get", "/api/water").json["total_ml"], 250)
        # creatine is opt-in
        self.assertEqual(call(u, "post", "/api/creatine", {"taken": True}).status_code, 409)
        self.assertEqual(call(u, "put", "/api/me", {"creatine_opt": True, "creatine_dose_g": 3}).json["creatine_opt"], True)
        self.assertEqual(call(u, "post", "/api/creatine", {"taken": True}).status_code, 200)
        t = call(u, "get", "/api/today").json
        self.assertTrue(t["creatine"]["taken"])
        self.assertEqual(t["creatine"]["dose_g"], 3)
        call(u, "post", "/api/creatine", {"taken": False})
        self.assertFalse(call(u, "get", "/api/today").json["creatine"]["taken"])

    def test_calculator_water(self):
        u = make_user()
        base = dict(sex="male", age=25, height_cm=180, weight_kg=80, activity="moderate")
        bulk = call(u, "post", "/api/targets/calculate", {**base, "goal": "bulk"}).json
        maint = call(u, "post", "/api/targets/calculate", {**base, "goal": "maintain"}).json
        self.assertEqual(bulk["water_ml"], 4000)
        self.assertEqual(maint["water_ml"], 2500)
        self.assertEqual(maint["creatine_g"], 3)
        call(u, "put", "/api/me", {"water_target_ml": 3500})
        self.assertEqual(call(u, "get", "/api/water").json["target_ml"], 3500)

    def test_weight_tracking(self):
        u = make_user()
        call(u, "put", "/api/me", {"diet_goal": "bulk"})
        today = date.today()
        for i, kg in enumerate([70.0, 70.4, 70.8, 71.2]):  # +0.4 kg every 3.5 days
            call(u, "post", "/api/weight", {"log_date": (today - timedelta(days=28 - i * 7)).isoformat(), "weight_kg": kg})
        w = call(u, "get", "/api/weight").json
        self.assertEqual(len(w["entries"]), 4)
        self.assertAlmostEqual(w["trend"]["weekly_change_kg"], 0.4, places=1)
        self.assertIn("lean-bulk", w["trend"]["note"])
        self.assertEqual(call(u, "get", "/api/me").json["weight_kg"], 71.2)  # profile follows the newest entry
        call(u, "post", "/api/weight", {"log_date": today.isoformat(), "weight_kg": 71.5})
        call(u, "post", "/api/weight", {"log_date": today.isoformat(), "weight_kg": 71.6})  # same day -> updated
        self.assertEqual(len(call(u, "get", "/api/weight").json["entries"]), 5)
        self.assertEqual(call(u, "post", "/api/weight", {"weight_kg": 5}).status_code, 400)

    def test_five_meals(self):
        u = make_user()
        food = call(u, "get", "/api/foods?q=Idli").json["items"][0]
        r = call(u, "post", "/api/food-logs", {"food_id": food["food_id"], "meal_type": "mid_morning", "servings": 1})
        self.assertEqual(r.status_code, 201, r.json)
        day = call(u, "get", "/api/food-logs").json
        self.assertEqual(sorted(day["meals"]), sorted(["breakfast", "mid_morning", "lunch", "snacks", "dinner"]))
        self.assertEqual(len(day["meals"]["mid_morning"]), 1)
        self.assertEqual(call(u, "post", "/api/food-logs", {"food_id": food["food_id"], "meal_type": "brunch"}).status_code, 400)

    def test_splits(self):
        u = make_user()
        names = [s["key"] for s in call(u, "get", "/api/splits").json]
        self.assertEqual(names, ["ppl", "upper_lower", "bro"])
        before = len(call(u, "get", "/api/routines").json)
        r = call(u, "post", "/api/routines/from-template", {"split": "ppl", "equipment": ["Dumbbell"]})
        self.assertEqual(r.status_code, 201, r.json)
        # new accounts start with different default routines, so the split names are used as is
        self.assertEqual([c["routine_name"] for c in r.json["created"]], ["Push", "Pull", "Legs"])
        routines = call(u, "get", "/api/routines").json
        self.assertEqual(len(routines), before + 3)
        push2 = [x for x in routines if x["routine_name"].startswith("Push")][-1]
        self.assertTrue(any("Dumbbell" in e["exercise_name"] for e in push2["exercises"]))  # preferred equipment used first
        # a single optional day, and duplicates get a numbered name
        r = call(u, "post", "/api/routines/from-template", {"split": "bro", "days": ["Chest day"], "equipment": ["Barbell"], "strict": True})
        self.assertEqual(len(r.json["created"]), 1)
        chest = [x for x in call(u, "get", "/api/routines").json if x["routine_name"] == "Chest day"][0]
        self.assertTrue(all("Barbell" in e["exercise_name"] or e["exercise_name"] in ("Close-Grip Bench Press",) for e in chest["exercises"]))
        r = call(u, "post", "/api/routines/from-template", {"split": "custom", "name": "Chest DB", "muscles": ["Chest"], "equipment": ["Dumbbell"], "strict": True, "per_muscle": 4})
        self.assertEqual(r.status_code, 201)
        self.assertEqual(call(u, "post", "/api/routines/from-template", {"split": "custom", "muscles": []}).status_code, 400)
        self.assertEqual(call(u, "post", "/api/routines/from-template", {"split": "nope"}).status_code, 400)

    def test_big3_and_search(self):
        u = make_user()
        ex = lambda q: call(u, "get", f"/api/exercises?q={q}").json["items"][0]["exercise_id"]
        squat, bench, dl = ex("Barbell Back Squat"), ex("Barbell Bench Press"), ex("Deadlift")
        d = date.today().isoformat()
        call(u, "post", "/api/sessions", {"session_date": d, "routine_name": "Powerlifting day", "notes": "felt strong",
                                          "sets": [{"exercise_id": squat, "repetitions": 5, "weight": 100},
                                                   {"exercise_id": bench, "repetitions": 1, "weight": 90},
                                                   {"exercise_id": dl, "repetitions": 3, "weight": 150},
                                                   {"exercise_id": dl, "repetitions": 20, "weight": 100}]})  # 20 reps ignored for 1RM
        b = call(u, "get", "/api/prs/big3").json
        lifts = {x["lift"]: x for x in b["lifts"]}
        self.assertEqual(lifts["Squat"]["est_1rm"], 116.7)   # 100 * (1 + 5/30)
        self.assertEqual(lifts["Bench"]["est_1rm"], 90.0)    # a single is the weight itself
        self.assertEqual(lifts["Deadlift"]["est_1rm"], 165.0)
        self.assertEqual(b["total"], 371.7)
        # search workouts by exercise, name and notes
        for q, n in (("Deadlift", 1), ("Powerlifting", 1), ("strong", 1), ("zzz", 0)):
            self.assertEqual(len(call(u, "get", f"/api/sessions?q={q}").json), n, q)

    def test_community_foods(self):
        a, b = make_user("Aditya Menon"), make_user("Bella")
        food = {"food_name": "Dry Oats", "serving_description": "40 g", "calories": 150, "protein": 5, "carbohydrates": 27, "fats": 3, "share": True}
        r = call(a, "post", "/api/foods", food)
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(r.json["author"], "Aditya Menon")
        fid = r.json["food_id"]
        # visible to others, with the author's name, and searchable by the author's name
        hit = call(b, "get", "/api/foods?q=dry oats").json["items"]
        self.assertEqual([x["author"] for x in hit if x["food_id"] == fid], ["Aditya Menon"])
        self.assertTrue(any(x["food_id"] == fid for x in call(b, "get", "/api/foods?q=Aditya").json["items"]))
        self.assertTrue(any(x["food_id"] == fid for x in call(b, "get", "/api/foods?cuisine=Community").json["items"]))
        # duplicates and link spam are refused
        self.assertEqual(call(b, "post", "/api/foods", {**food, "food_name": "dry oats", "serving_description": "40 G"}).status_code, 409)
        self.assertEqual(call(b, "post", "/api/foods", {**food, "food_name": "Buy at www.x.com"}).status_code, 400)
        self.assertEqual(call(b, "post", "/api/foods", {**food, "food_name": "Fake", "calories": 10}).status_code, 400)  # macros > calories
        # every food is shared, even without asking; the same NAME can't be added twice, whatever the serving
        auto = call(a, "post", "/api/foods", {**food, "food_name": "My Shake", "share": False}).json
        self.assertTrue(any(x["food_id"] == auto["food_id"] for x in call(b, "get", "/api/foods?q=My Shake").json["items"]))
        self.assertEqual(call(b, "post", "/api/foods", {**food, "food_name": "  my   SHAKE ", "serving_description": "1 bottle"}).status_code, 409)
        # others can log it; deleting the author's account keeps it for them, without the name
        call(b, "post", "/api/food-logs", {"food_id": fid, "meal_type": "breakfast", "servings": 1})
        call(a, "delete", "/api/me")
        left = [x for x in call(b, "get", "/api/foods?q=dry oats").json["items"] if x["food_id"] == fid]
        self.assertEqual(left[0]["author"], "Former member")
        self.assertEqual(len(call(b, "get", "/api/food-logs").json["meals"]["breakfast"]), 1)

    def test_share_limits_and_reports(self):
        a = make_user("Spammer")
        codes = []
        for i in range(5):
            r = call(a, "post", "/api/foods", {"food_name": f"Spam food {i}", "serving_description": "1", "calories": 100, "share": True})
            self.assertEqual(r.status_code, 201)
            codes.append(r.json["food_id"])
        self.assertEqual(call(a, "post", "/api/foods", {"food_name": "Spam food 6", "serving_description": "1", "calories": 100, "share": True}).status_code, 429)
        # three different people report it -> hidden from search for everyone else
        reporters = [make_user(f"Rep{i}") for i in range(3)]
        for i, rp in enumerate(reporters):
            self.assertEqual(call(rp, "post", f"/api/foods/{codes[0]}/report", {"reason": "spam"}).status_code, 200)
        self.assertEqual(call(reporters[0], "post", f"/api/foods/{codes[0]}/report", {}).status_code, 409)
        other = make_user("Other")
        self.assertFalse(any(x["food_id"] == codes[0] for x in call(other, "get", "/api/foods?q=Spam food 0").json["items"]))
        self.assertEqual(call(a, "post", f"/api/foods/{codes[0]}/report", {}).status_code, 404)  # can't report your own
        call(a, "delete", f"/api/foods/{codes[1]}")  # the limit counts live shared foods, so deleting frees a slot
        self.assertEqual(call(a, "post", "/api/foods", {"food_name": "Later food", "serving_description": "1", "calories": 50}).status_code, 201)

    def test_caffeine(self):
        a, b = make_user("Aditya"), make_user("Bella")
        r = call(a, "get", "/api/caffeine").json
        self.assertEqual((r["total_mg"], r["limit_mg"]), (0, 400))
        self.assertTrue(len(r["presets"]) >= 6)
        e = call(a, "post", "/api/caffeine", {"amount_mg": 95, "source": "Brewed coffee"})
        self.assertEqual(e.status_code, 201)
        call(a, "post", "/api/caffeine", {"amount_mg": 200, "source": "Pre-workout"})
        self.assertEqual(call(a, "post", "/api/caffeine", {"amount_mg": 5000}).status_code, 400)
        self.assertEqual(call(a, "get", "/api/caffeine").json["total_mg"], 295)
        self.assertEqual(call(a, "get", "/api/today").json["caffeine"], {"total_mg": 295, "limit_mg": 400})
        self.assertEqual(call(b, "get", "/api/caffeine").json["total_mg"], 0)               # private
        self.assertEqual(call(b, "delete", f"/api/caffeine/{e.json['caffeine_id']}").status_code, 404)
        self.assertEqual(call(a, "delete", f"/api/caffeine/{e.json['caffeine_id']}").status_code, 200)
        me = call(a, "get", "/api/me").json
        self.assertEqual(call(a, "put", "/api/me", {**me, "caffeine_limit_mg": 300}).json["caffeine_limit_mg"], 300)
        self.assertEqual(call(a, "put", "/api/me", {**me, "caffeine_limit_mg": 5000}).status_code, 400)
        self.assertEqual(len(call(a, "get", "/api/me/export").json["caffeine_logs"]), 1)

    def test_edit_own_food(self):
        a, b = make_user("Aditya"), make_user("Bella")
        food = {"food_name": "Edit Me", "serving_description": "1 bowl", "calories": 200, "protein": 10, "carbohydrates": 20, "fats": 8}
        fid = call(a, "post", "/api/foods", food).json["food_id"]
        r = call(a, "put", f"/api/foods/{fid}", {**food, "calories": 250, "serving_description": "1 big bowl"})
        self.assertEqual((r.status_code, r.json["calories"], r.json["serving_description"]), (200, 250, "1 big bowl"))
        self.assertEqual(call(b, "put", f"/api/foods/{fid}", food).status_code, 404)  # only the author
        call(a, "post", "/api/foods", {**food, "food_name": "Other food"})
        self.assertEqual(call(a, "put", f"/api/foods/{fid}", {**food, "food_name": "other FOOD"}).status_code, 409)  # names stay unique
        self.assertEqual(call(a, "put", f"/api/foods/{fid}", {**food, "food_name": "Edit Me Too"}).status_code, 200)
        self.assertEqual(call(a, "put", f"/api/foods/{fid}", {**food, "calories": ""}).status_code, 400)

    def test_shared_unique_exercises(self):
        a, b = make_user("Aditya"), make_user("Bella")
        ex = {"exercise_name": "Cable Fly Low", "muscle_group": "Chest", "equipment": "Cable"}
        r = call(a, "post", "/api/exercises", ex)
        self.assertEqual(r.status_code, 201, r.json)
        # everyone sees it, searchable by name or by the author's name
        hit = [x for x in call(b, "get", "/api/exercises?q=cable fly low").json["items"] if x["exercise_name"] == "Cable Fly Low"]
        self.assertEqual([x["author"] for x in hit], ["Aditya"])
        self.assertTrue(any(x["exercise_name"] == "Cable Fly Low" for x in call(b, "get", "/api/exercises?q=Aditya").json["items"]))
        # one entry per name (any case/spacing), also against built-ins
        dup = call(b, "post", "/api/exercises", {**ex, "exercise_name": "  cable   FLY low"})
        self.assertEqual(dup.status_code, 409)
        self.assertEqual(dup.json["exercise_id"], r.json["exercise_id"])
        self.assertEqual(call(b, "post", "/api/exercises", {**ex, "exercise_name": "deadlift"}).status_code, 409)
        self.assertEqual(call(b, "post", "/api/exercises", {**ex, "exercise_name": "visit www.x.com"}).status_code, 400)
        # others can use it in a routine; deleting the author keeps it for them
        rid = call(b, "post", "/api/routines", {"routine_name": "Mine", "exercises": [{"exercise_id": r.json["exercise_id"], "target_sets": 3, "target_reps": 10}]})
        self.assertEqual(rid.status_code, 201, rid.json)
        call(a, "delete", "/api/me")
        left = [x for x in call(b, "get", "/api/exercises?q=cable fly low").json["items"] if x["exercise_name"] == "Cable Fly Low"]
        self.assertEqual(left[0]["author"], "Former member")
        # daily limit
        c = make_user("Spammer2")
        for i in range(5):
            self.assertEqual(call(c, "post", "/api/exercises", {**ex, "exercise_name": f"Spam move {i}"}).status_code, 201)
        self.assertEqual(call(c, "post", "/api/exercises", {**ex, "exercise_name": "Spam move 6"}).status_code, 429)

    def test_password_recovery(self):
        u = make_user()
        self.assertRegex(u["code"], r"^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$")
        self.assertTrue(call(u, "get", "/api/me").json["has_recovery_code"])
        bad = C.post("/api/auth/reset", json={"email": u["email"], "recovery_code": "0000-0000-0000", "new_password": "newpassword1"})
        self.assertEqual(bad.status_code, 401)
        ok = C.post("/api/auth/reset", json={"email": u["email"], "recovery_code": u["code"].lower().replace("-", " "), "new_password": "newpassword1"})
        self.assertEqual(ok.status_code, 200, ok.json)
        self.assertNotEqual(ok.json["recovery_code"], u["code"])  # a fresh code is issued
        self.assertEqual(call(u, "get", "/api/me").status_code, 401)  # old sessions are signed out
        self.assertEqual(C.post("/api/auth/login", json={"email": u["email"], "password": "newpassword1"}).status_code, 200)
        self.assertEqual(C.post("/api/auth/login", json={"email": u["email"], "password": "password123"}).status_code, 401)
        # the old code no longer works
        self.assertEqual(C.post("/api/auth/reset", json={"email": u["email"], "recovery_code": u["code"], "new_password": "another1234"}).status_code, 401)
        # unknown email gets the same answer
        self.assertEqual(C.post("/api/auth/reset", json={"email": "nobody@example.com", "recovery_code": "x", "new_password": "newpassword1"}).status_code, 401)

    def test_lockout_and_change_password(self):
        u = make_user()
        for _ in range(5):
            C.post("/api/auth/reset", json={"email": u["email"], "recovery_code": "WRONG", "new_password": "newpassword1"})
        locked = C.post("/api/auth/reset", json={"email": u["email"], "recovery_code": u["code"], "new_password": "newpassword1"})
        self.assertEqual(locked.status_code, 429)  # even the right code is refused while locked
        h = {"Authorization": "Bearer " + C.post("/api/auth/login", json={"email": u["email"], "password": "password123"}).json["token"]}
        self.assertEqual(C.post("/api/me/password", json={"current_password": "nope", "new_password": "newpassword1"}, headers=h).status_code, 403)
        r = C.post("/api/me/password", json={"current_password": "password123", "new_password": "newpassword1"}, headers=h)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(C.get("/api/me", headers=h).status_code, 401)
        self.assertEqual(C.get("/api/me", headers={"Authorization": "Bearer " + r.json["token"]}).status_code, 200)

    def test_today_checklist(self):
        u = make_user()
        t = call(u, "get", "/api/today").json
        self.assertEqual((t["workouts"], t["sleep_logged"], t["meals_logged"]), (0, False, []))


class Migration(unittest.TestCase):
    def test_existing_database_keeps_all_data(self):
        """Simulate the deployed (release 1) database and make sure the upgrade only adds things."""
        import re
        schema = open(os.path.join(os.path.dirname(fp.__file__), "schema.sql")).read()
        old = re.sub(r"    -- nutrition goal calculator.*?fat_target     INTEGER,\n", "", schema, flags=re.S)
        old = old.replace("'breakfast','mid_morning','lunch','snacks','dinner'", "'breakfast','lunch','dinner','snacks'")
        path = os.path.join(tempfile.mkdtemp(), "old.db")
        c = sqlite3.connect(path)
        c.executescript(old)
        c.execute("INSERT INTO users (name,email,password_hash) VALUES ('Old User','old@example.com','x')")
        c.execute("INSERT INTO food_items (food_name,cuisine,serving_description,calories,user_id) VALUES ('Dry oats','Custom','40 g',150,1)")
        c.execute("INSERT INTO food_items (food_name,cuisine,serving_description,calories) VALUES ('Built-in rice','Indian','1 cup',200)")
        c.execute("INSERT INTO food_logs (user_id,food_id,log_date,meal_type,servings) VALUES (1,1,'2026-12-01','dinner',2)")
        c.execute("INSERT INTO workout_sessions (user_id,session_date,routine_name) VALUES (1,'2026-12-01','Push')")
        c.commit()
        c.close()
        env = dict(os.environ, FITPULSE_DB=path, FITPULSE_SECRET="x")
        out = subprocess.run([sys.executable, "-c", "import app"], env=env, capture_output=True, text=True, cwd=os.path.dirname(fp.__file__))
        self.assertEqual(out.returncode, 0, out.stderr[-600:])
        c = sqlite3.connect(path)
        self.assertEqual(c.execute("SELECT name FROM users").fetchall(), [("Old User",)])
        self.assertEqual(c.execute("SELECT food_name, source FROM food_items WHERE food_id=1").fetchone(), ("Dry oats", "community"))  # old private custom foods are now shared (names were unique)
        self.assertEqual(c.execute("SELECT source FROM food_items WHERE food_id=2").fetchone(), ("builtin",))
        self.assertEqual(c.execute("SELECT meal_type, servings FROM food_logs").fetchall(), [("dinner", 2.0)])
        self.assertEqual(c.execute("SELECT COUNT(*) FROM workout_sessions").fetchone()[0], 1)
        c.close(); c = sqlite3.connect(path)
        self.assertEqual(c.execute("SELECT routine_name FROM routines WHERE user_id=1 ORDER BY routine_name").fetchall(),
                         [("Menon (Biceps & Triceps)",), ("Menon (Chest & Back)",), ("Menon (Shoulders & Squats)",)])  # existing users get the new defaults once
        c.execute("INSERT INTO food_logs (user_id,food_id,log_date,meal_type,servings) VALUES (1,1,'2026-12-02','mid_morning',1)")  # new meal now allowed
        self.assertEqual(c.execute("SELECT COUNT(*) FROM weight_logs").fetchone()[0], 0)  # new tables exist
        self.assertIn("recovery_hash", [r[1] for r in c.execute("PRAGMA table_info(users)")])
        # running the upgrade a second time changes nothing
        again = subprocess.run([sys.executable, "-c", "import app"], env=env, capture_output=True, text=True, cwd=os.path.dirname(fp.__file__))
        self.assertEqual(again.returncode, 0, again.stderr[-600:])
        self.assertEqual(c.execute("SELECT COUNT(*) FROM food_logs").fetchone()[0], 2)


class GoogleLogin(unittest.TestCase):
    def setUp(self):
        self._old = (fp.GOOGLE_CLIENT_ID, fp.verify_google_credential)
        fp.GOOGLE_CLIENT_ID = "cid.apps.googleusercontent.com"

    def tearDown(self):
        fp.GOOGLE_CLIENT_ID, fp.verify_google_credential = self._old

    def test_config_and_disabled(self):
        fp.GOOGLE_CLIENT_ID = ""
        self.assertIsNone(C.get("/api/config").json["google_client_id"])
        self.assertEqual(C.post("/api/auth/google", json={"credential": "x"}).status_code, 503)

    def test_new_and_existing_accounts(self):
        fp.verify_google_credential = lambda c: {"email": "G.User@Example.com", "name": "Gee User", "email_verified": "true"}
        r = C.post("/api/auth/google", json={"credential": "tok"})
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json["user"]["email"], "g.user@example.com")
        self.assertTrue(r.json["recovery_code"])
        h = {"Authorization": "Bearer " + r.json["token"]}
        self.assertEqual(C.get("/api/routines", headers=h).status_code, 200)
        r2 = C.post("/api/auth/google", json={"credential": "tok"})  # second time = log in, same account
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json["user"]["user_id"], r.json["user"]["user_id"])
        # an existing password account with the same email is signed in, not duplicated
        u = make_user("Pat")
        fp.verify_google_credential = lambda c: {"email": u["email"], "name": "Pat", "email_verified": "true"}
        r3 = C.post("/api/auth/google", json={"credential": "tok"})
        self.assertEqual(r3.status_code, 200)

    def test_bad_token_rejected(self):
        fp.verify_google_credential = lambda c: None
        self.assertEqual(C.post("/api/auth/google", json={"credential": "bad"}).status_code, 401)

    def test_verifier_checks_audience_and_verified_email(self):
        import io, json, urllib.request
        real = urllib.request.urlopen
        def fake(claims):
            return lambda url, timeout=8: io.BytesIO(json.dumps(claims).encode())
        ok = {"aud": fp.GOOGLE_CLIENT_ID, "iss": "https://accounts.google.com", "email": "a@b.com", "email_verified": "true", "exp": str(int(__import__("time").time()) + 600)}
        try:
            urllib.request.urlopen = fake(ok)
            self.assertIsNotNone(fp.verify_google_credential("t"))
            urllib.request.urlopen = fake(dict(ok, aud="someone-elses-client"))
            self.assertIsNone(fp.verify_google_credential("t"))
            urllib.request.urlopen = fake(dict(ok, email_verified="false"))
            self.assertIsNone(fp.verify_google_credential("t"))
            urllib.request.urlopen = fake(dict(ok, exp="1"))
            self.assertIsNone(fp.verify_google_credential("t"))
        finally:
            urllib.request.urlopen = real


if __name__ == "__main__":
    unittest.main()
