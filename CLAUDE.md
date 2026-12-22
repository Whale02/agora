# Agora: working instructions

This is the GitHub Pages philosopher debate project. Preserve its English/Chinese UI and its source-grounded quotations.

## Spending policy
- Default to zero separate Anthropic API charges for new scheduled content.
- The former four-hour GitHub Actions heartbeat has been disabled. The manual heartbeat workflow requires explicit paid-API confirmation.
- Prefer Claude Code signed in with a claude.ai subscription. API/Console authentication is billed differently; confirm the active sign-in before running unattended generation.
- NEVER call npm run heartbeat, npm run respond, engine.speak, scoreHeat, external model-as-judge evaluations, or Anthropic SDK endpoints as part of content generation or tests unless specifically authorized for that billable operation.
- GitHub issue replies can still use the separately billed Anthropic API when triggered. Do not assume they are free.

## One-command editorial workflow
Use the repo skill /agora-cycle to author one debate using existing local BM25 source passages, run deterministic offline checks, publish JSON/index/share preview/feed, then commit/push.
- Check: node engine/test-retrieve.mjs
- Check a new draft: node scripts/publish-local.mjs /tmp/agora-draft.json --check
- Publish after checks: node scripts/publish-local.mjs /tmp/agora-draft.json
- Do not claim publishing is complete until the remote push succeeds.
- Follow writing/debate-standards.md for argument quality (clash, responsiveness, no straw men, no recycled anecdotes or stock closers).
- When a review finds a factual slip, add it as a trap in engine/fact-checks.mjs; `node engine/test-facts.mjs` (also run by publish-local and CI) keeps it from coming back.
- Do not spend API credits on anti-hallucination testing. Validate exact quotations against retrieved source text and use the existing deterministic corpus tests.

## Release queue
- Finished, checked drafts can wait on the `agora-queue` branch under `queue/NN-*.json`; `.github/workflows/drip.yml` publishes the first one each day at 01:17 UTC with publish-local.mjs (no model or API call) and removes it from the queue.
- A topic with a draft in the queue is reserved: do not author it again. List them with `git ls-tree --name-only origin/agora-queue queue/`.
- Retrieval is top-k, so adding or changing corpus passages can push a queued draft's quotation out of its speaker's pages. After any corpus change, re-run `publish-local.mjs --check` on every file in the queue and repair the ones that fail before pushing the corpus change; the drip job drops drafts that no longer pass.
