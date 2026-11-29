# Changelog

## 1.2.0

- `botlens robots check --format json`: each AI bot's policy, a summary per purpose (training, AI search, user fetch, other AI) and the findings, for scripts and CI.
- `botlens robots check -` reads robots.txt from standard input. Local files already worked; a missing file now gives a clear error.
- `analyzeRobots(text)` in the API: the same structured result from robots.txt text.

## 1.1.0

- **Traffic sent back:** counts visitors arriving from ChatGPT, Perplexity, Claude, Gemini, Copilot, Meta AI, Le Chat, DeepSeek, Grok and You.com (by referrer or `utm_source`), and compares them with each company's AI crawling: crawls per visit, best return, and companies that crawl without sending anyone.
- `--compare <days>`: the latest period vs the one before, per crawler and per AI product, with big changes called out.
- `--format csv`: one row per crawler for spreadsheets.
- Reads the referrer field from combined logs and JSON (Cloudflare `ClientRequestReferer`, `referer`, `http_referer`…), and says when logs don't have one.
- Simpler README with common tasks, where to find logs, and an FAQ.

## 1.0.0

- First release.
- Reads Nginx/Apache combined and common logs and JSON lines (Cloudflare, Vercel, generic), including `.gz` files and stdin, streaming.
- 28 AI crawlers classified by purpose: training, AI search, user fetch, other.
- `--verify`: checks claimed bots against official IP ranges (OpenAI, Perplexity) and reverse DNS (Google, Apple) to flag fake bots. Range lists are cached for a day.
- `--robots`: per-bot robots.txt policy and requests to disallowed paths.
- `botlens robots check` and `botlens robots --block <purposes>` for AI crawler policies, including Google-Extended and Applebot-Extended.
- Findings: fake bots, blocked AI search bots, inconsistent training policies, rule-breaking bots, high error rates, bandwidth hotspots.
- Terminal, Markdown and JSON output.
