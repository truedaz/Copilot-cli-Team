# Example
Work as a team to produce a fun musical app for kids to play with and learn to make music. inspire by house beats, DJ desk.

# TEST
Write an app that proves the team has

# TEAM TEST
Create a simple html page which prints a response from each team member so we can determine who talks wit who and all tea members are working. Each team member should confirm :
- their role
- Their response to the project and the next steps


# LANDER
Recreate the game - Lander on the Acorn Archimedes.
Research exactly how the game worked, what the objectives were, how controls worked.
Recreate the game as accuratly as possible.
Provided sources:
https://lander.bbcelite.com/about_site/about_this_project.html
https://lander.bbcelite.com/

# PERMISSIONS
Create an app that proves the team has permission to :
- access live information from the internet
- install apps locally to achieve goals.

# AI News
Create an app that Reads aloud the Latest AI news.
Butotn to collect news.
list articles
Speaker icon on each to read them aloud.

Settigns page with field to use Googles Female Voice and enter API KEY, stored securly in local .env file.


# BOXWORLD
Recreate this nostalgic game as accuratly as possible.
Research the what all levels looked like and re-create.
controls wasd
Reference: https://www.youtube.com/watch?v=X2MMVHSKUms
https://classicreload.com/boxworld-full-game.html

# AFFILIATE LINK APP
/create AFFILIATE_APP, an automated affiliate content agent app using Node.js, Express, and SQLite. Use node-cron for scheduling and refer to all scheduled tasks using the command: create.

The app runs four autonomous agents that research keywords, write SEO articles, publish them to a public-facing site, and monitor performance. All agents log every action to SQLite with timestamp, agent name, status, and result.

Agents:
The Agents all run GPT-4.1 LLM on Copilot CLI.
Researcher runs Monday 6am. It scrapes Google Trends RSS, Reddit (public JSON API, no key), and Amazon bestsellers for the configured niche. It scores and saves the top 10 keyword/article ideas to the DB with status pending.

Writer runs Monday 8am. It pulls pending ideas from DB and calls the OpenAI API to write a 1200–1800 word SEO-optimised affiliate article for each. Articles include naturally placed product recommendation links built from the affiliate link template in settings. Saves completed articles to DB with status draft.

Publisher runs Monday 10am. It pulls draft articles and publishes them to the public-facing site via its API or file system. Updates each DB record to published with timestamp and live URL.

Monitor runs Sunday 6am. It checks published article performance and logs a weekly snapshot of view counts and top articles to DB.

Public Site:

Spin up a clean public-facing blog site on a separate route or subdomain that serves the published articles. It should look like a real content site — not a dashboard. Fast, readable, minimal design. Each article gets its own URL slug generated from the title. Include a homepage that lists recent articles with titles and excerpts.

Dashboard GUI served at /admin:

Dashboard page shows: articles written this week, total published, token spend today vs daily budget, and a table of recent articles with title, status, date, and live link. Include a "Run All Agents Now" button for manual trigger.

Logs page shows a live-updating scrollable log feed from DB filtered by agent name, with errors highlighted.

Settings page shows a form that reads and writes settings.json. Include Save and test connection buttons for OpenAI. Fields: NICHE, AFFILIATE_TAG, AFFILIATE_LINK_TEMPLATE, OPENAI_API_KEY, ARTICLES_PER_WEEK, MIN_WORD_COUNT, GPT_MODEL, DAILY_TOKEN_BUDGET.

Cost protection:

Track total tokens used today in SQLite. If DAILY_TOKEN_BUDGET is exceeded, block all further LLM calls until the next day and log a warning.

Affiliate link format:

Links are built as https://amazon.co.uk/s?k={keyword}&tag={AFFILIATE_TAG} using the AFFILIATE_TAG from settings. This tag is the only Amazon credential needed — no login or payment details are stored anywhere in the app.

On first run:

If settings.json is empty or missing keys, redirect all admin traffic to the settings page with a prompt to complete setup before agents will activate.

The app should be fully running after a single start command with no manual configuration of hosting or infrastructure.

