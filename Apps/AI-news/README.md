AI News Reader

Simple SPA that collects recent AI-related stories (via Hacker News Algolia), lists them, and lets users read each article aloud using Google Cloud Text-to-Speech.

Usage:
1. cd Apps/AI-news
2. npm install
3. npm start
4. Open http://localhost:3000 and use Settings to save your Google API key (server will store it in .env)

Optional: set `AI_NEWS_PORT` if you need a different port, e.g. `AI_NEWS_PORT=3010 npm start`.
Optional: set `DEV_FRONTEND_ORIGINS` (comma-separated) for CORS, e.g. `DEV_FRONTEND_ORIGINS=http://localhost:3005,http://192.168.0.18:3005`.

Security: The API key is stored server-side in Apps/AI-news/.env which is gitignored.
