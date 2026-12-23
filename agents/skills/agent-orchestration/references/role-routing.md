# Role routing for Kimi Code and Antigravity

When running under Kimi Code or Google Antigravity, compose shared skills with native subagents:
- Reviewer: `code-review` + read-only inspection.
- Security reviewer: `security-review` + read-only inspection.
- Architect: `autoplan` and `eng-review` as relevant + non-editing plan mode.
- Refactor planner: `refactor-planner` + non-editing plan mode.
- Researcher: `research` on the main agent; explore local repository evidence before web search.
- Critic: `critique` on the main agent; do not edit.
- Debugger: `systematic-debugging`, then code edits only after reproducing and confirming the root cause.
- Tester: `test-writer` or `test-driven-development`; limit edits to tests unless explicitly asked otherwise.
- Documentation writer: `documentation`; limit edits to documentation.
- PR writer: `pull-request` on the main agent; do not edit or create a PR unless explicitly asked.
