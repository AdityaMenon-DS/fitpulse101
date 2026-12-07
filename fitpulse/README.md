# FitPulse

Workout tracking + calorie/nutrition tracking + sleep logging in one web app.
Capstone project for the Digital Humanities & Data Skills minor.

**Stack:** Flask (Python) · SQLite (local) / Postgres (Vercel) · Vue 3 · plain SVG charts · installable PWA. No build step.

## Run it

```bash
cd fitpulse
pip install -r requirements.txt     # just Flask
python app.py                       # http://127.0.0.1:5000
```

The database (`instance/fitpulse.db`) is created and seeded on first start.
Create an account on the login screen; new accounts get starter Push / Pull / Legs routines.

> The frontend loads Vue 3 from the unpkg CDN and fonts from Google Fonts, so the first load needs internet.
> To work fully offline, download `vue.global.prod.js` into `public/` and change the `<script>` tag in `public/index.html`.

Run the API tests: `python -m unittest test_api -v`

## Project layout

```
app.py          Flask app: auth, REST API, dashboard maths, serves the frontend
schema.sql      SQLite schema (7 brief tables + routines + routine_exercises)
db.py           SQLite locally / Postgres on Vercel (same SQL, translated)
api/index.py    Vercel serverless entry point
vercel.json     Vercel routing
seed_data.py    Exercise library, 143-food catalogue (Indian, American, European/Western, Arabic/Middle Eastern), mock partner products
test_api.py     9 API tests (auth, volume maths, PRs, food totals, sleep across midnight, isolation, mock labelling)
public/
  index.html    Entry page
  style.css     Responsive dark design (phone-first layout, safe-area aware)
  manifest.webmanifest, sw.js, icons/   Installable-app files (PWA)
  app.js        Vue app: auth, dashboard, workouts, nutrition, sleep, partner store, settings
```

## Feature checklist (from the brief)

| Brief requirement | Where |
|---|---|
| Log exercises, sets, reps, weight, date, notes | Workouts → Log workout |
| Exercise library with muscle group + equipment tags | Workouts → Exercise library (+ custom exercises) |
| Create / save / edit / reuse routines | Workouts → Routines |
| Session history | Workouts → History (view, edit, delete) |
| Volume, PRs, frequency, progress over time | Workouts → Progress, Dashboard |
| Food diary by meal | Nutrition |
| Food search across 4 cuisines, expandable | Nutrition → Add food (cuisine filter) |
| Serving size + calories, macros when available | Food entries; macro coverage shown |
| Calories vs personal target | Nutrition + Dashboard |
| Custom foods | Nutrition → "Add a custom food" |
| Estimate disclaimer | Nutrition + Dashboard |
| Sleep logging, weekly trends, notes | Sleep |
| Dashboard with data-only insights | Dashboard |
| Gymshark partner area, FITPULSE10 | Partner page. Every item links to its matching real Gymshark product page, plus a category fallback. Footnote states there's no affiliation; the promo code is marked as a not-active demo |
| Exercise demo videos (professor feedback) | "▶ Demo" button in the exercise library, workout logger, and routines; opens a YouTube video in a popup |
| Privacy: minimal data, auth, user control | Hashed passwords, signed tokens, per-user queries, Settings → export / delete |

## Definitions used

- **Total volume** = Σ (weight × reps) over all logged sets.
- **Personal record** = heaviest weight logged for an exercise (also shows best session volume and best estimated 1RM).
- **Estimated 1RM** = Epley: weight × (1 + reps / 30).
- **Weekly streak** = consecutive Monday-start weeks with at least one session. The current week doesn't break it until it ends.

## Demo videos and Gymshark links

- **Videos:** `VIDEOS` in `seed_data.py` maps an exercise name to a YouTube video ID (all 59 built-in exercises). To add one, add `"Exercise Name": "<11-char id>"` and restart; existing databases are updated automatically. Custom exercises show a "Search YouTube" form-tutorial link instead. Every exercise row also has a direct "YouTube ↗" link next to "▶ Demo".
- **Embedding is controlled by each uploader.** If a video refuses to play in the popup, use the "Open on YouTube" button or swap the ID in `VIDEOS`.
- **Gymshark links:** `MOCK_PRODUCTS` in `seed_data.py`. Each item has a product page `url` and a category `browse_url`. Seasonal colourways sell out or get retired, so re-check the product links before your presentation; the category links are the durable ones. Joggers and shorts link straight to their category pages. Links verified 2026-12-03.
- There is no real partnership: the page footnote says the project isn't affiliated with Gymshark, and `FITPULSE10` is marked as a demo, not-active code.

## Limitations / future scope

- Nutrition values are approximate seed estimates; verify against IFCT / USDA before relying on them.
- Switching weight unit in Settings doesn't convert past entries.
- No password reset or email verification (prototype).
- Not covered by the brief but natural next steps: PWA, barcode scanning, wearable sync, Tableau/Excel analysis of exported data.

## Use it on your phone (Vercel deploy)

FitPulse is an installable web app (PWA): once deployed, open the URL on your phone and add it to the home screen (iPhone: Safari → Share → Add to Home Screen; Android: menu → Install app). It works on any phone or computer with a browser.

Vercel can't keep a SQLite file, so production uses Postgres. Locally nothing changes (SQLite is still used when `DATABASE_URL` is not set).

1. Push this folder to a GitHub repo (`.gitignore` already skips the local DB).
2. On vercel.com: **Add New → Project** → import the repo. Framework preset: **Other**. Leave build settings empty.
3. In the project: **Storage → Create → Neon (Postgres)** and connect it to the project. This adds `DATABASE_URL` automatically.
4. **Settings → Environment Variables:** add `FITPULSE_SECRET` = a long random string (e.g. run `python -c "import secrets;print(secrets.token_hex(32))"`). Tokens are signed with it, so keep it private and don't change it afterwards or everyone is logged out.
5. **Deploy** (or Redeploy after adding the variables). Tables and the exercise/food seed data are created automatically on the first request.
6. Open `https://<your-project>.vercel.app`, create an account, install to the home screen.

CLI alternative: `npm i -g vercel && vercel` from this folder, then add the two settings above and `vercel --prod`.

Notes: your data lives in your Neon database, so the phone and laptop see the same account. Logging needs an internet connection (the app shell is cached, your data is not). The Postgres path was written to share the same SQL as SQLite but could not be run against a real Postgres in the build environment, so check one full flow (register, log a workout, a meal, sleep, the dashboard) right after the first deploy.
