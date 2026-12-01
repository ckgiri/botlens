# Changelog

## 1.4.0

- **98 AI crawlers** (was 84), from the [Known AI Bots](https://github.com/known-ai-bots/known-ai-bots) list via aicrawlers 1.2.0. New ones include ElevenlabsCrawler, Reflectionbot, SBIntuitionsBot, ExaSearchBot, ShapBot, LinkupBot, Cloudflare-AI-Search and Google-GeminiNotebook.
- More crawlers can be verified against official IP lists: OAI-AdsBot, CCBot, DuckAssistBot, Applebot, Google's crawlers and agents, Mistral and Kimi.
- Purposes corrected from the operators' documentation, for example Amazonbot now counts as training.
- Removed tokens no operator documents, including ExaBot, which also matched Exalead's unrelated search crawler.

## 1.3.0

- **84 AI crawlers** (was 28): the list now comes from [aicrawlers](https://github.com/ckgiri/aicrawlers), which is checked every week for new bots. New ones include ChatGPT Agent, Claude-Code, Gemini-Deep-Research, DeepSeekBot, GrokBot, xAI-Grok, MistralAI-Training, Amzn-SearchBot, TikTokSpider, QwenBot, KimiBot, Hunyuan, ERNIEBot and Bravebot. It is bundled in, so botlens still has no dependencies.
- Matching is on whole tokens, so a User-Agent that only contains a crawler's name inside another word is no longer counted.
- More crawlers can be verified: GoogleOther-Image, GoogleOther-Video (reverse DNS) and Amazonbot (reverse DNS).
- robots.txt checks also cover `Webzio-Extended`.
- README: the supported-crawler list is shown in full.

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
