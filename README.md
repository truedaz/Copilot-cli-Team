# Copliot CLI Agent Team

I built this Github Copilot CLI agent interface after being inspired by Claude Opus 4.6 Team mechanics.
It's Github Copilot CLI delivered in a frontend web GUI. Built to run locally or in the cloud.

I wanted to create a app dev team using Copilot to use its features and keep costs down.

Features:
- All Copilot Models selection
- Interacct with a single LLM or an Agent team.
- Agent Teams members can use different models, or use the proset team profile to range between Nil, Low, Medium, High costs & performance.
- Ask the LLM or team to build apps as you see fit
- preview the app with the Test App feature, or via direct url created for each project
- Feedback to Telegram chat
- run commands from Telegram chat
- LLM memory. Ask the LLM to remember something, or add it manually in setings

Built using:
- Github Copilot CLI
- next.js

Hope you like it. Pleae credit me if this helps you :)


# Server info:
Running privatly at: cli.rockvegas.co.uk

# Running loccaly
```
npm start
```





# Copilot Agent CLI

This repository provides a lightweight web GUI around the GitHub Copilot CLI for running LLM-driven "agent" tasks and building small demo apps locally or on a server.

Quick start — setup, config, run
-------------------------------

Prerequisites
- Node.js 22+ and npm
- Git

Clone and install
```bash
git clone <repo-url> apps/CLI
cd apps/CLI
npm install
```

Create configuration
- Copy the example env: `cp .env.example .env`
- Edit `.env` and set required values:
    - `TELEGRAM_BOT_TOKEN` — your Telegram bot token
    - `chatId` — Telegram chat id to receive notifications
    - `PUBLIC_BASE_URL` — public base URL (used for webhooks), e.g. `https://cli.example.com`
    - `IP_LOCK`, `ALLOWED_IPS`, `ADMIN_USER`, `ADMIN_PASSWORD` — optional security settings

Run locally
```bash
npm start
```
The server listens on port 3005 by default. Open `http://localhost:3005`.

Settings GUI behavior
- The Settings page reads `TELEGRAM_BOT_TOKEN` and `chatId` from `.env` if present and displays them in the GUI as read-only (marked "loaded from .env").
- Use the GUI to edit other settings or to save a new `settings.json` (note: secrets in `.env` are authoritative).

Deploying to a server
- Use a process manager such as `pm2`:
    ```bash
    pm2 start server.js --name copilot-web
    pm2 save
    pm2 startup
    ```
- When behind a reverse proxy (Apache/Nginx) proxy `/api` and `/telegram` to `http://localhost:3005`.

Security & publishing
- Remove secrets from the repo before making it public (rotate any keys that were committed).
- Keep `.env` out of source control — `.gitignore` already ignores `.env` files.

Telegram setup

1. Create a Telegram bot and get a token
     - Open a chat with @BotFather in Telegram and run `/newbot`. Follow the prompts to name your bot and choose a username.
     - BotFather will return a token like `123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11`. Copy this value.

2. Obtain your chat ID
     - For a private chat: send a message to your bot, then call:
         ```bash
         curl "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates"
         ```
         Inspect the JSON response and find `chat.id` under the `message` object.
     - For a group chat: add the bot to the group, send a message, and use the same `getUpdates` approach to find the group chat id.
     - Alternative: use a helper bot like @userinfobot to get your numeric chat id.

3. Configure the app
     - Copy the example env and edit `.env`:
         ```bash
         cp .env.example .env
         nano .env
         ```
     - Set the values:
         - `TELEGRAM_BOT_TOKEN=<your bot token>`
         - `chatId=<your chat id>`
         - `PUBLIC_BASE_URL=https://your.public.url` (required for webhooks)

4. Register the webhook (server must be publicly reachable over HTTPS)
     - From the running server host (or via the GUI) call:
         ```bash
         curl -X POST http://localhost:3005/api/telegram/webhook/set
         ```
     - If your server is behind a reverse proxy or has a public base URL, the app will register the webhook URL using the `PUBLIC_BASE_URL` value.
     - For local development, use `ngrok` or a similar tunnel to expose HTTPS and then call the endpoint.

5. Test notifications
     - Use the GUI -> Settings -> "Send Telegram Test" button, or send a message programmatically:
         ```bash
         curl -X POST "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/sendMessage" \
             -H 'Content-Type: application/json' \
             -d '{"chat_id": <YOUR_CHAT_ID>, "text": "Test message"}'
         ```

Notes
- If `TELEGRAM_BOT_TOKEN` and `chatId` are set in `.env`, the Settings GUI will display them as read-only and mark them as "loaded from .env". To change those values, edit `.env` and restart the server.
- Keep tokens out of source control and rotate them if they are ever exposed.

Further notes
- See `Apps/` for demo apps (AI-news, pretty_app). Each app may have its own `.env` file under the app folder.
- Use `.env.example` for safe sharing of configuration templates.

# Other details
The rest of this README contains advanced deployment notes and command references.

---

## License

© 2026 cli.rockvegas.co.uk

This project is free to use for personal, non‑commercial purposes. If you plan to use it for commercial gain—integrating into a product, service, or any for‑profit venture—you must obtain a license; please contact me for approval. Unauthorized commercial use, redistribution, or resale is prohibited.


