# Trip Guru — AI integration

Trip Guru connects to AI assistants in two ways. Both run on **one shared tool layer** that reuses the app's own logic, so there is no duplicated business logic and no second database:

1. **Ask AI** (`/fittrack/ask-ai`): a chat page inside the app, powered by the **Gemini API free tier**. It works from any country and can read and write data (writes need your confirmation).
2. **Remote MCP server** (`https://<site>/mcp`) with **OAuth 2.1**, for **ChatGPT, Claude, Gemini Connected Apps** and any other MCP client.

## 1. Architecture

```
 Trip Guru web app (Next.js, Firebase Hosting)
   ├─ /fittrack/ask-ai ──(Firebase callable, ID token)──► askAi (Cloud Function) ──► Gemini API
   │                                                          │ function calling
   └─ /connect-ai  (OAuth consent + connection manager)       ▼
                                                   ┌──────────────────────────────┐
 ChatGPT / Claude / Gemini ──HTTPS──► /mcp ───────►│ src/ai/registry.ts           │
   (Hosting rewrite → mcp function)                │  executeTool(): scopes,      │
   /.well-known/oauth-*, /mcp-auth/*  (OAuth 2.1)  │  validation, confirmation,   │
                                                   │  rate limit, audit log       │
                                                   │      │                       │
                                                   │  src/ai/tools/*  (~35 tools) │
                                                   │      │  reuse ../src/workout,│
                                                   │      │  ../src/lib/nutrition │
                                                   │  src/ai/repo.ts (Admin SDK)  │
                                                   └──────┬───────────────────────┘
                                                          ▼
                                                 Existing Firestore data
```

- **Code:** `functions/src/ai/`
  - `registry.ts`: tool catalogue and the single execution path.
  - `tools/*`: the tools.
  - `repo.ts`: Firestore access. It uses the same document paths and write rules as `src/firebase/*.firestore.ts`.
  - `gemini.ts` and `askAi.ts`: Ask AI.
  - `mcp/server.ts`, `mcp/http.ts`, `mcp/oauth.ts`: the MCP server.
- **Shared logic:** the functions are bundled with esbuild (`functions/build.mjs`), so they import the app's code directly, including `analytics`, `recovery`, `utils` (PRs, habits, splits), `nutritionCalculators`, `nutritionSuggestions`, `indianFoodDatabase` and `homeWorkout`.
- **Writes:** AI writes trigger the existing Cloud Functions exactly as the app does. For example, the workout-saved push and the water goal/streak trigger both run.

## 2. Feature inventory

| Feature | Data (Firestore) | AI access |
|---|---|---|
| Profile (age, height, weight, goal, prefs, timezone, gym time) | `users/{uid}/fittrack/profile` | read |
| Weekly split schedule | profile `weekSchedule` | read, write (`update_weekly_schedule`) |
| Gym workouts (sets, volume, duration) | `users/{uid}/fittrackWorkouts` | read, write (log / update) |
| PRs, habits, weekly goals, per-split plans, rest days, rep targets | `users/{uid}/fittrack/state` | read; PRs and habits are updated on log; `save_split_plan` |
| Rep/hold targets + attempts | state `targets`, `fittrackTargetAttempts` | read |
| Body weight | `fittrackBodyStats` | read, write (`log_body_weight`) |
| Home (no-equipment) workouts, routines, GIF media | `fittrackHomeWorkouts`, `fittrackHomeExercises`, `homeWorkout.ts` | read |
| Exercise library (built-in + custom), tips, sub-muscles | `exerciseLibrary.ts`, `fittrackCustomExercises`, `muscleCoverage.ts` | read |
| Recovery model, muscle balance, consistency score, analytics | `recovery.ts`, `analytics.ts` | read |
| Diet log (meals, macros, micros, targets) | `users/{uid}/nutritionLogs/{date}` | read, write (log / update food) |
| Food database (Indian DB, shared `globalFoods`, custom foods) | `indianFoodDatabase.ts`, `globalFoods`, `customFoods` | read |
| Water intake and goals | `waterLogs`, `waterSettings` | read, write (`log_water`) |
| Not exposed | progress photos, checklist, reminders, partners admin, deletes | — |

Training partners: when your account is an **accepted** partner of another account, workout tools use the owner's FitTrack data, the same as the app does. Diet and water always stay your own.

## 3. Tools

**Read** (35 total with the writes below). Scope in brackets.

- **Profile:** `get_my_profile`, `get_fitness_goals`, `get_body_metrics` [profile:read]; `get_daily_targets` [nutrition:read]
- **Workouts:** `get_workout_history` (paged), `get_workout_details`, `get_workout_summary` (week/month), `get_exercise_history`, `get_personal_records`, `get_recovery_status`, `search_exercises`, `get_exercise_details`, `get_home_workout_routines`, `search_home_exercises` [workouts:read]
- **Plans:** `get_today_workout`, `get_current_workout_plan`, `suggest_exercises`, `get_rep_targets` [plans:read]
- **Nutrition:** `get_daily_diet`, `get_nutrition_summary`, `search_foods`, `suggest_meals`, `get_water_intake` [nutrition:read]
- **Analytics:** `get_muscle_group_balance`, `get_workout_consistency`, `get_weight_history`, `get_training_analytics`, `get_progress_report` [analytics:read]

**Write.** These always need confirmation.

- `log_workout`, `update_workout_log` [workouts:write]
- `update_weekly_schedule`, `save_split_plan` [plans:write]
- `log_food`, `update_food_log`, `log_water` [nutrition:write]
- `log_body_weight` [profile:write]

**Destructive:** none. No delete or reset tools are exposed.

"Generate a workout/diet plan" is done by the AI itself from real data:

- **Workout plan:** it reads goals, history, balance and recovery, then saves the result with `update_weekly_schedule` and `save_split_plan`.
- **Diet plan:** it reads targets and uses `search_foods` and `suggest_meals`, then logs meals with `log_food`. The app has no stored diet-plan feature, so no plan is saved.

### Response format (every tool)

```json
{ "ok": true,
  "data": { ... },
  "meta": { "generatedAt": "2026-12-08T10:00:00Z", "timezone": "Asia/Kolkata",
            "dateRange": {"from": "...", "to": "..."}, "units": {"weightKg": "kg"},
            "notes": ["estimates…"], "missingData": ["No food logged on …"],
            "pagination": {"limit": 20, "returned": 20, "hasMore": true, "nextCursor": "20"} } }
```

- On failure: `{ "ok": false, "error": { "code": "invalid_input|not_found|forbidden|rate_limited|conflict|internal", "message": "…" } }`.
- `missingData` tells the assistant what is not recorded, so it doesn't invent values.
- Food entries say whether values come from the database or are a custom estimate.

### Confirmation flow

- **Ask AI:** a write call pauses the turn and shows a card with an exact preview (e.g. *"Log 2 × Boiled Egg for Breakfast on 2026-12-08: 140 kcal, 12 g protein…"*). Nothing is saved until you tap **Save it**. Sending a new message instead counts as declining.
- **MCP:** write tools have `readOnlyHint: false`, so clients ask for permission. They are also two-step: a call without `confirm` returns only a preview, and the change is saved only when the call is repeated with `confirm: true` after you approve.

## 4. Security

**Who the user is**

- Ask AI uses the Firebase callable protocol: the verified ID token gives `request.auth.uid`.
- MCP uses OAuth access tokens bound to the user who approved them on `/connect-ai`.
- No tool accepts a user id. Tests check this.

**OAuth 2.1** (MCP authorization spec)

- **Discovery:** RFC 9728 protected-resource metadata and RFC 8414 authorization-server metadata.
- **Flow:** authorization code with **PKCE S256 only**. Codes are single-use and expire after 2 minutes.
- **Clients:**
  - **CIMD** (an https `client_id` URL, fetched with SSRF protection).
  - **DCR** (RFC 7591), needed by Gemini and older clients.
  - RFC 8707 `resource` binding, and RFC 9207 `iss` in the redirect.
- **Tokens:**
  - Access tokens last 1 hour. Refresh tokens last 30 days and are rotated on each use.
  - Tokens are opaque random strings. **Only SHA-256 hashes are stored**, and client secrets are hashed too.
  - When a token is refreshed, the server checks that the account is still enabled.
- **Consent:**
  - The `/connect-ai` page shows the client name and the host it will redirect to. Read scopes are pre-selected; write scopes are opt-in.
  - The decision endpoint needs a fresh Firebase ID token and accepts same-origin requests only.
  - The page can't be framed (`X-Frame-Options: DENY`).
- **Revocation:** `/mcp-auth/revoke`. You can also disconnect any assistant on `/connect-ai`.

**Scopes:** `profile:read`, `profile:write`, `workouts:read`, `workouts:write`, `plans:read`, `plans:write`, `nutrition:read`, `nutrition:write`, `analytics:read` (plus `offline_access`). MCP clients only see the tools their scopes allow.

**Rate limits** (per minute)

- 60 tool calls per user.
- 10 Ask AI messages per user.
- 30 anonymous OAuth calls per IP.

**Audit log:** each tool call writes an entry to `aiAuditLogs` with user, client, tool, outcome, argument *names* and duration. It never stores argument values or results.

**Server-only collections:** `aiOAuth*`, `aiAuditLogs` and `aiRateLimits` have no Firestore rules, so all client access is denied.

**Secrets:** `GEMINI_API_KEY` is stored in Secret Manager and never reaches the browser. No service-account keys are used.

**Errors:** internal errors return a generic message. Logs never contain tokens or personal data.

**Firestore rules fix (deploy it):** before this change, any signed-in user could read every user's `users/{uid}/**` data. Reads are now limited to the owner and accepted training partners.

**Privacy notes**

- **Gemini free tier:** Google may use free-tier prompts and responses to improve its products, and that includes the fitness data the tools return. Use a paid key, or don't use Ask AI, if that is not acceptable.
- **ChatGPT, Claude and Gemini Connected Apps** process the data under their own terms.

## 5. Configuration

| Name | Where | Required |
|---|---|---|
| `GEMINI_API_KEY` | Secret Manager: `npx firebase-tools functions:secrets:set GEMINI_API_KEY` | For Ask AI |
| `AI_APP_ORIGIN` | `functions/.env` | Only for a custom domain (default `https://<project>.web.app`) |
| `GEMINI_MODEL` | `functions/.env` | Optional, comma-separated fallback chain; default `gemini-3.6-flash,gemini-3.8-flash,gemini-3.5-flash-lite,gemini-3.7-flash` |

Get a free Gemini key at <https://aistudio.google.com/apikey>.

**Optional cleanup:** in the Firestore console → *Time-to-live*, add TTL policies on the field `expireAt` for these collection groups: `aiOAuthTokens`, `aiOAuthCodes`, `aiOAuthRequests`, `aiRateLimits`, `aiAuditLogs`.

## 6. Development and tests

```bash
cd functions
npm install
npm run build      # tsc --noEmit + esbuild bundle → lib/index.js
npm test           # 45 tests
```

What `npm test` covers:

- **Catalogue:** tool naming, schemas and Gemini schema compatibility.
- **Users and permissions:** user isolation, user-id arguments are ignored, scopes, partner resolution.
- **Input and data:** invalid input, empty history, missing nutrition values, pagination.
- **Writes:** confirmation is required, then PRs, habits and totals are updated like the app does.
- **Safety:** duplicate and future-date guards, database errors that don't leak details, audit log content, rate limiting.
- **Ask AI loop** with a scripted Gemini: approve, decline, implicit decline, invalid write, model fallback.
- **Full MCP + OAuth over HTTP** with the official MCP SDK client: discovery, DCR, PKCE, single-use codes, scope-filtered tools, two-step writes, refresh rotation, revocation, connection management, SSRF guard.

Tests use an in-memory Firestore/Auth fake (`functions/test/fakes`) and a scripted Gemini. They never touch real data, the network or emulators.

## 7. Deployment

You need to be logged in to the Firebase CLI with an account that can deploy the project. The project is already on the Blaze plan.

```bash
npx firebase-tools login
npx firebase-tools functions:secrets:set GEMINI_API_KEY     # paste the AI Studio key
npm run firebase:deploy                                     # rules, indexes, storage, functions
npx firebase-tools deploy --only hosting                    # Next.js app + /mcp rewrites
```

The production MCP URL is `https://trip-planner-gurunath-h.web.app/mcp`, or `https://<custom-domain>/mcp`.

Check the deploy:

1. `https://<site>/.well-known/oauth-protected-resource` returns JSON.
2. `/fittrack/ask-ai` answers *"What should I train today?"*.

**Cost:** one user stays inside the Firebase/GCP free tiers (Functions invocations, Firestore reads/writes, Secret Manager) and the Gemini free tier. Container images for the new functions may add a few cents of Artifact Registry storage.

## 8. Connecting assistants

| Assistant | Status for an Indian user on ChatGPT Free | How |
|---|---|---|
| **Ask AI (built in)** | ✅ Works | Open **Ask AI** in the sidebar. |
| **ChatGPT** | ❌ The Free plan has no custom MCP. Pro is read-only; full read/write needs Business, Enterprise or Edu. Plus support is unclear because OpenAI's own docs disagree. | chatgpt.com (web) → Plugins → **+** → *Add custom MCP server* → URL `https://<site>/mcp` → OAuth → approve on Trip Guru → install, then use `@` in a chat. |
| **Gemini app (Connected Apps)** | ❌ US only, personal account, English, Gemini history on | gemini.google.com → Settings → Connected Apps → add the MCP server URL. It registers itself via DCR. |
| **Claude** | ? Plan support not checked | claude.ai → Settings → Connectors → *Add custom connector* → `https://<site>/mcp`. |
| **Custom agents / Gemini API apps** | ✅ | Any MCP client with OAuth, or reuse `src/ai/registry.ts` + `geminiFunctionDeclarations()`. |

Plan and region rules for these assistants were checked against OpenAI and Google help pages in December 2026. They change often, so re-check them.

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| Ask AI: "not configured yet" | Set the `GEMINI_API_KEY` secret and redeploy the functions. |
| Ask AI: "free Gemini quota is used up" | Wait (the daily quota resets at midnight Pacific), or set `GEMINI_MODEL` to another free model. |
| Assistant says "Unauthorized" / reconnect | The access token expired and refresh failed. Disconnect and connect again from the assistant. |
| `/mcp` returns the Next.js 404 page | The Hosting rewrites are not deployed. Run `deploy --only hosting` and check that the `rewrites` in `firebase.json` come before the framework rewrites. |
| OAuth "redirect_uri is missing or not registered" | The client's registration is stale. Remove the connector in the assistant and add it again. |
| Times look off by a few hours | Set the correct timezone in the Trip Guru profile; the tools use it for "today". |
