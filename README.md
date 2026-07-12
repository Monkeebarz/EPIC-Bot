# EPIC Bot

The main Discord bot for the E.P.I.C. (Elite Poker Inner Circle) server. Handles site commands, AI chat, leaderboard, scheduling, Telegram code scraping, and more.

## Features

- AI Oracle (/ask and @mention responses)
- Leaderboard management
- Game scheduling
- Telegram channel scraping (casino codes from t.me/faircodes)
- Web search integration (Brave Search)
- Price/convert commands

## Slash Commands

| Command | Description |
|---------|-------------|
| `/ask [question]` | AI chat - sarcastic cult oracle |
| `/leaderboard` | Display current leaderboard |
| `/schedule` | Show upcoming scheduled games |
| `/roast [name]` | Roast a player |
| `/ship [player1] [player2]` | Ship two players |
| `/convert [amount] [from] [to]` | Currency conversion |
| `/price [crypto]` | Crypto price check |
| `/help` | Show all commands |

Also responds to @mentions with AI personality.

## Telegram Scraper

Polls t.me/faircodes every 30s for casino bonus codes and forwards them to Discord with role pings for each casino (Stake, Shuffle, Roobet, etc.).

## Tech Stack

- **Runtime:** Node.js + TypeScript
- **Discord:** discord.js v14
- **Telegram:** gramjs (polling mode)
- **AI:** OpenAI API via platform LLM
- **Database:** MySQL (raw mysql2/promise)
- **Search:** Brave Search API

## Setup

1. Set environment variables (DISCORD_BOT_TOKEN, DISCORD_CLIENT_ID, etc.)
2. `npm install`
3. `npm run dev`

## Deployment

Runs as part of the EPIC Society site: https://epicsociety.manus.space

The bot starts automatically when the server boots.