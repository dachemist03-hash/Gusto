# Investo AI Analyst Backend

Small local backend for AI-powered investment research digests.

## Run

```powershell
cd server
copy .env.example .env
# Edit .env and set OPENAI_API_KEY
npm start
```

Android emulator URL: `http://10.0.2.2:8787`

Local desktop health check:

```powershell
Invoke-WebRequest -UseBasicParsing http://localhost:8787/api/health
```

By default, `USE_OPENAI=false`, so the backend uses local analysis and makes no OpenAI API calls. Set `USE_OPENAI=true` only if you intentionally want API-backed summaries.

## Deploy

See `../DEPLOY.md` for Render deployment steps.
