"""API smoke tests. Run:  python -m unittest test_api -v"""
import os
import tempfile
import unittest
from datetime import date, timedelta

_tmp = tempfile.mkdtemp()
os.environ["FITPULSE_DB"] = os.path.join(_tmp, "test.db")
os.environ["FITPULSE_SECRET"] = "test-secret"

import app as fp  # noqa: E402


class FitPulseAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.c = fp.app.test_client()
        r = cls.c.post("/api/auth/register", json={"name": "Test", "email": "t@example.com", "password": "password123",
                                                   "calorie_target": 2000})
        assert r.status_code == 201, r.json
        cls.h = {"Authorization": "Bearer " + r.json["token"]}

    def get(self, url, **kw):
        return self.c.get(url, headers=self.h, **kw)

    def post(self, url, body):
        return self.c.post(url, json=body, headers=self.h)

    def test_01_auth(self):
        self.assertEqual(self.c.get("/api/me").status_code, 401)
        self.assertEqual(self.c.post("/api/auth/login", json={"email": "t@example.com", "password": "bad"}).status_code, 401)
        self.assertEqual(self.c.post("/api/auth/login", json={"email": "t@example.com", "password": "password123"}).status_code, 200)
        self.assertEqual(self.get("/api/me").json["calorie_target"], 2000)

    def test_02_seed_and_search(self):
        ex = self.get("/api/exercises?q=bench").json["items"]
        self.assertTrue(any("Bench" in e["exercise_name"] for e in ex))
        for cuisine in ("Indian", "American", "European/Western", "Arabic/Middle Eastern"):
            self.assertGreater(len(self.get(f"/api/foods?cuisine={cuisine}").json["items"]), 10, cuisine)
        self.assertTrue(self.get("/api/foods?q=biryani").json["items"])
        rs = self.get("/api/routines").json
        self.assertEqual(sorted(r["routine_name"] for r in rs), ["Menon (Biceps & Triceps)", "Menon (Chest & Back)", "Menon (Shoulders & Squats)"])  # default routines
        self.assertEqual([len(r["exercises"]) for r in sorted(rs, key=lambda r: r["routine_name"])], [5, 7, 4])

    def test_03_workout_volume_and_prs(self):
        bench = self.get("/api/exercises?q=Barbell Bench").json["items"][0]["exercise_id"]
        today = date.today()
        last_month = today.replace(day=1) - timedelta(days=3)
        self.post("/api/sessions", {"session_date": last_month.isoformat(), "routine_name": "Push",
                                    "sets": [{"exercise_id": bench, "repetitions": 8, "weight": 60}] * 3})
        r = self.post("/api/sessions", {"session_date": today.isoformat(), "routine_name": "Push",
                                        "sets": [{"exercise_id": bench, "repetitions": 8, "weight": 70},
                                                 {"exercise_id": bench, "repetitions": 6, "weight": 80},
                                                 {"exercise_id": bench, "repetitions": "", "weight": ""}]})
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(r.json["n_sets"], 2)  # blank row skipped
        self.assertEqual(r.json["volume"], 70 * 8 + 80 * 6)  # weight x reps, summed
        prog = self.get(f"/api/progress/exercise/{bench}").json
        self.assertEqual(prog["prs"]["max_weight"]["value"], 80)
        self.assertEqual(len(prog["series"]), 2)
        dash = self.get("/api/dashboard").json
        self.assertGreaterEqual(dash["workouts"]["this_week"], 1)
        bench_row = [x for x in dash["strength"]["big3"]["lifts"] if x["lift"] == "Bench"][0]
        self.assertEqual(bench_row["est_1rm"], 96.0)          # 80 x 6 -> 80 * (1 + 6/30)
        self.assertEqual(bench_row["heaviest"]["weight"], 80)
        self.assertIsNone(dash["strength"]["big3"]["total"])   # squat and deadlift not logged yet
        self.assertEqual(self.post("/api/sessions", {"sets": []}).status_code, 400)

    def test_04_food_log_and_custom(self):
        food = self.get("/api/foods?q=Idli").json["items"][0]
        self.assertEqual(self.post("/api/food-logs", {"food_id": food["food_id"], "meal_type": "breakfast", "servings": 2}).status_code, 201)
        cf = self.post("/api/foods", {"food_name": "Mum's sabzi", "serving_description": "1 bowl", "calories": 180})
        self.assertEqual(cf.status_code, 201)
        self.assertIsNone(cf.json["protein"])  # macros unknown, not guessed
        self.post("/api/food-logs", {"food_id": cf.json["food_id"], "meal_type": "lunch", "servings": 1})
        day = self.get("/api/food-logs").json
        self.assertEqual(day["totals"]["calories"], 130 * 2 + 180)
        self.assertEqual(day["remaining"], 2000 - 440)
        self.assertLess(day["totals"]["macro_coverage"], 1)  # custom food lacks macros
        self.assertEqual(self.post("/api/food-logs", {"food_id": food["food_id"], "meal_type": "brunch"}).status_code, 400)

    def test_05_sleep(self):
        r = self.post("/api/sleep", {"bedtime": "23:30", "wake_time": "07:00", "quality": 4})
        self.assertEqual(r.json["duration_min"], 450)  # crosses midnight
        self.assertEqual(len(self.get("/api/sleep").json), 1)
        self.post("/api/sleep", {"bedtime": "00:00", "wake_time": "06:00"})  # same day -> upsert
        self.assertEqual(len(self.get("/api/sleep").json), 1)
        self.assertEqual(self.post("/api/sleep", {"bedtime": "25:00", "wake_time": "07:00"}).status_code, 400)

    def test_06_routines(self):
        sq = self.get("/api/exercises?q=Back Squat").json["items"][0]["exercise_id"]
        r = self.post("/api/routines", {"routine_name": "Leg day 2", "exercises": [{"exercise_id": sq, "target_sets": 5, "target_reps": 5}]})
        self.assertEqual(r.status_code, 201)
        rid = r.json["routine_id"]
        u = self.c.put(f"/api/routines/{rid}", json={"routine_name": "Leg day B"}, headers=self.h)
        self.assertEqual(u.json["routine_name"], "Leg day B")
        self.assertEqual(self.c.delete(f"/api/routines/{rid}", headers=self.h).status_code, 200)

    def test_07_isolation_and_privacy(self):
        r = self.c.post("/api/auth/register", json={"name": "B", "email": "b@example.com", "password": "password123"})
        hb = {"Authorization": "Bearer " + r.json["token"]}
        self.assertEqual(self.c.get("/api/sessions", headers=hb).json, [])
        sid = self.get("/api/sessions").json[0]["session_id"]
        self.assertEqual(self.c.get(f"/api/sessions/{sid}", headers=hb).status_code, 404)
        self.assertIn("sleep_logs", self.get("/api/me/export").json)
        self.assertEqual(self.c.delete("/api/me", headers=hb).status_code, 200)

    def test_08_partner_is_labelled_mock(self):
        p = self.c.get("/api/partner").json
        self.assertEqual(p["status"], "PROPOSED CONCEPT")
        self.assertIn("NOT an active discount code", p["disclaimer"])

    def test_09_videos_and_partner_links(self):
        items = self.get("/api/exercises").json["items"]
        by = {e["exercise_name"]: e for e in items}
        self.assertEqual(by["Barbell Bench Press"]["video_id"], "0h6a68JdU2U")
        self.assertEqual(sum(1 for e in items if e["video_id"]), len(fp.seed_data.VIDEOS))
        # every video id is a plausible 11-char YouTube id and every video maps to a real exercise
        for name, vid in fp.seed_data.VIDEOS.items():
            self.assertIn(name, by, name)
            self.assertRegex(vid, r"^[A-Za-z0-9_-]{11}$")
        p = self.c.get("/api/partner").json
        for prod in p["products"]:
            self.assertTrue(prod["url"].startswith("https://www.gymshark.com/"), prod["name"])
            self.assertTrue(prod["browse_url"].startswith("https://www.gymshark.com/collections/"), prod["name"])
        builtin = [e for e in items if not e["user_id"]]
        self.assertEqual([e["exercise_name"] for e in builtin if not e["video_id"]], ["Incline Dumbbell Curl"])  # every built-in has a video except this newer one (the app offers a YouTube search for it)
        for prod in p["products"]:
            self.assertIn("/products/", prod["url"], prod["name"])  # every item links to a specific product page
        self.assertIn("/products/", next(x for x in p["products"] if "T-Shirt" in x["name"])["url"])
        self.assertIn("lifting-straps", next(x for x in p["products"] if "Straps" in x["name"])["url"])


    def test_10_goal_calculator(self):
        base = dict(sex="male", age=25, height_cm=180, weight_kg=80, activity="moderate")
        r = self.post("/api/targets/calculate", {**base, "goal": "bulk"}).json
        self.assertEqual(r["bmr"], 1805)                 # 10*80 + 6.25*180 - 5*25 + 5
        self.assertEqual(r["tdee"], 2798)                # x 1.55
        self.assertEqual(r["calories"], 3080)            # +10 %
        self.assertEqual(r["protein"], 144)              # 1.8 g/kg
        self.assertAlmostEqual(r["calories"], 4 * r["protein"] + 4 * r["carbs"] + 9 * r["fat"], delta=15)
        cut = self.post("/api/targets/calculate", {**base, "goal": "cut"}).json
        mnt = self.post("/api/targets/calculate", {**base, "goal": "maintain"}).json
        self.assertLess(cut["calories"], mnt["calories"])
        self.assertGreater(cut["protein"], mnt["protein"])  # higher protein while cutting
        self.assertGreater(r["calories"], mnt["calories"])
        self.assertEqual(self.post("/api/targets/calculate", {**base, "goal": "bulk", "age": 16}).status_code, 400)
        self.assertEqual(self.post("/api/targets/calculate", {**base, "goal": "cut", "weight_kg": 45}).status_code, 400)  # BMI < 18.5

    def test_11_save_targets_and_show_them(self):
        me = self.c.put("/api/me", json={"calorie_target": 3080, "protein_target": 144, "carb_target": 430, "fat_target": 86,
                                         "diet_goal": "bulk", "sex": "male", "age": 25, "height_cm": 180, "weight_kg": 80,
                                         "activity": "moderate"}, headers=self.h)
        self.assertEqual(me.status_code, 200, me.json)
        self.assertEqual(me.json["protein_target"], 144)
        self.assertEqual(self.get("/api/food-logs").json["targets"]["fat"], 86)
        self.assertEqual(self.get("/api/dashboard").json["nutrition"]["targets"]["goal"], "bulk")
        bad = self.c.put("/api/me", json={"protein_target": 9999}, headers=self.h)
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(self.c.put("/api/me", json={"diet_goal": "yolo"}, headers=self.h).status_code, 400)
        self.assertIsNone(self.c.put("/api/me", json={"protein_target": ""}, headers=self.h).json["protein_target"])

if __name__ == "__main__":
    unittest.main()
