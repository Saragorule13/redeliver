# Taste

- Wants the assistant to stop after completing the requested change and wait for explicit go-ahead before moving on to the next planned step. Confidence: 0.75
- Prefers the assistant to lay out an ordered, step-by-step plan ("tell me what to do, guide me") and let the user drive which step to execute next, rather than acting autonomously across multiple steps. Confidence: 0.75
- Wants detailed markdown write-ups of progress (decisions, architecture, implementation status, test coverage, remaining work) generated as checkpoints before continuing to the next phase. Confidence: 0.6
- Project progress docs should also cover setup steps, a committed `.env.example` (secrets kept only in gitignored `.env.local`), test logins/credentials, a per-feature status table, and an AI usage log (token/credit usage plus AI-assisted development entries). Confidence: 0.65
