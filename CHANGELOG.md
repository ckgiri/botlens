# Changelog

## 1.0.0

- First release.
- Reads Nginx/Apache combined and common logs and JSON lines (Cloudflare, Vercel, generic), including `.gz` files and stdin, streaming.
- 28 AI crawlers classified by purpose: training, AI search, user fetch, other.
- `--verify`: checks claimed bots against official IP ranges (OpenAI, Perplexity) and reverse DNS (Google, Apple) to flag fake bots. Range lists are cached for a day.
- `--robots`: per-bot robots.txt policy and requests to disallowed paths.
- `botlens robots check` and `botlens robots --block <purposes>` for AI crawler policies, including Google-Extended and Applebot-Extended.
- Findings: fake bots, blocked AI search bots, inconsistent training policies, rule-breaking bots, high error rates, bandwidth hotspots.
- Terminal, Markdown and JSON output.
