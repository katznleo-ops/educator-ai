# EduCator

EduCator is a responsive tutoring website framework for exploring questions across subjects. This branch turns the original single-question page into a welcome page, study dashboard, and multi-turn chat experience.

## What's included

- A branded entry page describing the tutoring experience.
- A dashboard with subject starters, prompt ideas, and an open-ended composer.
- Multi-turn chat with a tutor-style system prompt, loading state, retry option, and copy-answer control.
- Conversation history saved in the current browser using `localStorage`, with search, rename, delete, and clear controls. There is no account or cloud sync in this starter framework.
- Responsive layout and basic accessible labels/keyboard behavior.
- A serverless endpoint at `api/solve.js` that accepts conversation history and calls the model service from the server. It never exposes the API credential to frontend code.

## Site structure

- `index.html` + `landing.css` — the public landing page.
- `educator/app/index.html` + `app.css` + `app.js` — the study app. Routes live in the URL hash (`#/chat/<id>`, `#/nb/<id>/plan`, `#/nb/<id>/quiz/<id>`, …), so refreshing keeps the learner where they were on any static host.
- `markdown.js` — safe Markdown + math renderer for answers; `vendor/katex/` — self-hosted KaTeX.

### Notebooks

Notebooks are private study spaces. Each has a goal, level, pace, optional target date, an AI-generated learning plan (lessons with objectives that can be started as guided sessions and marked complete), AI-generated multiple-choice quizzes with saved attempts, and its own chat sessions that never appear in the general chat list. Notebook sessions send the notebook's goal, plan progress, and recent quiz misses to the tutor as context.

### How the tutor adapts and keeps students moving

- **Learner profile** per notebook (level, strengths, gaps, mistake patterns), updated after every quiz, diagnostic, and warm-up with one request that also rewrites lessons not yet started.
- **Lessons are earned**: at least 6 exchanges with the tutor (or 4 once the tutor says the student is ready), then a lesson quiz of 70% or more.
- **Coach** on the home page and notebook overview recommends the next step (warm-up, lesson, lesson quiz, final check) instead of only listing options.
- **Review**: missed or guessed quiz questions return in warm-ups after 1, 3, 7, and 14 days; flashcard decks; a mistake log.
- **Class materials** are summarized once and used in every session, quiz, and plan update. **Progress reports** can be printed or copied.
- Hint buttons, confidence checks, read-aloud, voice input, explanation styles, Mermaid diagrams, streaks, and a weekly goal.

### Gemini Decisions API (optional, separate key)

`api/decide.js` and a server-side guard in `api/solve.js` use the Gemini Decisions API (`gemini-decision-1`) with its own key, so decision traffic never uses the tutor's quota. Set these on the Vercel project:

- `GEMINI_DECISIONS_API_KEY` (required to enable decision features)
- `GEMINI_DECISIONS_MODEL` (optional, defaults to `gemini-decision-1`)

With the key set: chat messages (including attached photos/PDFs) are checked for answer-seeking before the tutor replies; lesson objectives are scored after every tutor reply to unlock the lesson quiz; free-form sessions are scored against every plan objective, gap, and mistake pattern to update the learner profile; quizzes get short-answer questions graded by rubric; every generated quiz is fact-checked; mistakes are sorted by pattern; uploaded class materials are mapped to plan objectives. Without the key, each feature falls back to its earlier behavior.

### Sign in (Google or a simple profile)

The app opens on a sign-in screen. Students can continue with Google or just type the name the tutor should use (plus an optional grade). Name-only profiles are protected by a password (at least 6 characters), stored only as a salted PBKDF2 hash; profiles made before passwords existed are asked to set one. Each profile also gets a one-time recovery code (shown once, stored only as a hash) that resets a forgotten password from the sign-in screen; the Account page (`#/account`) changes the password or issues a new code. Because data lives in the browser, this keeps out other people using the same device but is not a substitute for server accounts. The tutor gets the first name and grade with every request and addresses the student by name. Each profile's chats, notebooks and activity are stored under their own keys in the browser, so people sharing a device stay separate. The first profile created on a device keeps any data saved before sign-in existed.

Google sign-in needs one Vercel variable:

- `GOOGLE_CLIENT_ID`: an OAuth 2.0 "Web application" client ID from Google Cloud Console (APIs & Services → Credentials). Add every site origin to its Authorized JavaScript origins.

`/api/auth` returns the client ID (GET) and verifies Google ID tokens with Google before the app accepts them (POST). Without the variable, the Google button is replaced by a note and name-only profiles still work.

## Run the frontend locally

Because the site calls a serverless endpoint, opening `index.html` directly will not provide a working chat API. Serve the static files locally and run the API in a compatible serverless development environment, or deploy the project to a platform that serves the `api/` function.

The frontend defaults to the same-origin endpoint `/api/solve`. If your frontend and API are deployed on different domains, set `window.EDUCATOR_API_URL` to the full API URL before `app.js` loads, and add the frontend origin to the server's allowed origins (or `EXTRA_ORIGINS`). Do not put an API key in `index.html`, `app.js`, or any other browser-delivered file.

## API contract

`POST /api/solve`

```json
{
  "messages": [
    { "role": "user", "text": "Can you explain fractions?" },
    { "role": "model", "text": "A fraction represents part of a whole…" },
    { "role": "user", "text": "Can you show an example?" }
  ]
}
```

Returns `{ "answer": "…", "model": "…" }`. Optional fields: `"stream": true` streams newline-delimited JSON (`{"t":"text"}` chunks, then `{"done":true}`); `"format": "json"` asks the model for a single JSON object (used for plans and quizzes; never streamed); `"context"` (string, up to 12000 characters) is appended to the system prompt as learner context. The existing `{ "prompt": "…" }` input shape remains accepted for compatibility. The backend reads `GEMINI_API_KEY` from the server environment; those deployment settings are intentionally kept separate from the website framework.

**Models: two tiers with fallback.** Everyday tutoring and quick tasks (regular quizzes, flashcards, refreshers, reports) use the light tier: `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite`. Deep work uses the deep tier: `gemini-3.8-flash`, then `gemini-3-flash`, then `gemini-2.5-flash`. Deep work is learning plans, plan and profile reviews, diagnostics and final checks, reading class files, and chat messages the Decisions API judges hard. Without the Decisions API, a message over 2,500 characters or with a PDF counts as deep. Override the lists with `GEMINI_LIGHT_MODELS` / `GEMINI_DEEP_MODELS` (comma-separated). A model that is rate-limited (429), overloaded (500/503/504) or not found (404) is skipped. When a whole tier is exhausted, the other tier is used, up to 6 models within about 45 seconds. A name that doesn't exist for the key is matched to its real ID (for example `gemini-3-flash` → `gemini-3-flash-preview`). The answering model and tier are returned in `X-EduCator-Model` and `X-EduCator-Tier`. `GEMINI_MODEL` is no longer used.

## Fair use, analytics, and crash reports

- **Rate limits** (`api/_limits.js`): per device (a random browser ID sent as `client`), 20 tutor requests a minute and 600 a day, plus 60 / 2,500 decision checks. Per network address the limits are higher (200 a minute and 8,000 a day for the tutor; 500 / 30,000 for decisions), so a class sharing one school network isn't blocked. Counts are kept in each function instance's memory, so they are a first line of defense, not an exact quota. Also set a budget alert in Google Cloud.
- **Analytics:** Vercel Web Analytics loads on `*.vercel.app` pages. Turn it on in the Vercel project (Analytics → Enable). The app also sends a few named steps (`signed_up`, `notebook_created`, `plan_ready`, `lesson_started`, `quiz_finished`, `lesson_completed`, and so on) with no personal data. Custom events need a Vercel plan that supports them; page views work on every plan.
- **Crash reports:** browser errors are sent to `/api/report` (message, code location, screen name, browser; never chat text or names) and appear in the Vercel logs as `[educator][client-error]`.
- **Privacy page:** `privacy.html`, linked from the landing page, the sign-in screen, and the Account page.
- **Backups:** Account → Download a backup / Restore from a backup / Delete all my data.

## Chat history and privacy

Conversation history is stored in this browser only. Clearing site data or using a different browser/device removes or does not show that history. Messages sent to the chat are sent to the configured backend for a response. Add authentication, a database, rate limits, privacy disclosures, and abuse protection before opening this as a public service.

## Next steps

- Choose and configure the hosting/API deployment.
- Add sign-in and cloud-synced chat history if needed.
- Add per-user data controls, rate limiting, and clear privacy/education-safety policies before public launch.
- Add tests and monitoring for the API and frontend.
