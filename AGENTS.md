# AGENTS.md

Instructions for AI coding agents (Codex, GPT models and others) working in this repository.

**Read [`CLAUDE.md`](CLAUDE.md) in full before doing anything.** Its shared rules apply to every agent and cover requirements, data invariants, portal integration (never probe the real portal and never read `.env`), the working agreement on `docs/jornada.md` and `docs/plano/`, documentation practice, and machine resources.

Where `CLAUDE.md` names Claude-specific things (Claude Code features, subagents, Claude models), follow the intent with your own tools: for example, choose the model and effort in proportion to the task, and keep the same review and recording practices.

## GPT model equivalents

When selecting a GPT model for a role assigned to a Claude model, use the latest available version in the corresponding GPT family.

| Claude model | GPT family |
| --- | --- |
| Opus | Sol |
| Sonnet | Terra |
| Haiku | Luna |
