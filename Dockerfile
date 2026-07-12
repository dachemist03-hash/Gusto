# Deploy Investo AI Analyst

This deploys only the backend in `server/`. Do not put `server/.env` in GitHub.

## Recommended: Render

1. Create a GitHub repository for this project.
2. Push this folder to GitHub.
3. Go to Render and create a new Blueprint or Web Service from that repository.
4. If using the Blueprint, Render reads `render.yaml`.
5. Set the secret environment variable:

```text
OPENAI_API_KEY=your_new_openai_api_key
```

6. Confirm these settings:

```text
Root directory: server
Build command: npm install
Start command: npm start
Health check path: /api/health
```

7. After deploy, open:

```text
https://your-service-name.onrender.com/api/health
```

You want:

```json
{"ok":true,"aiEnabled":true}
```

If `aiEnabled` is false, the hosted environment variable is missing.

## Update Android

After you have the Render URL, replace the local backend URLs in:

```text
app/src/main/java/com/gusto/investo/MainActivity.java
```

Set the first AI analyst URL to:

```text
https://your-service-name.onrender.com/api/analyze/symbol
```

Then rebuild and reinstall the APK.

## Notes

- Your phone can use the hosted backend anywhere because it is public HTTPS.
- Your OpenAI API key stays on Render, not inside the Android app.
- Render free services may sleep after inactivity, so the first request can be slow.
