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

If `OPENAI_API_KEY` is not set, the backend returns a deterministic fallback digest so the Android integration can still be tested.

## Deploy

See `../DEPLOY.md` for Render deployment steps.
