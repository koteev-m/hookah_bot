# Codex workflow

[AGENTS.md](../AGENTS.md) owns project identity, scope, safety, validation, Git and release rules.
They apply to the main Codex and every subagent. This document owns execution and delegation
policy; it does not grant additional permissions.

## Ownership and configuration

The main Codex independently investigates, plans, implements, tests, fixes errors and delivers
the result within the authorized scope. It checks delegated findings and remains accountable
for integration and validation. ChatGPT supports product strategy, requirements, research, UX,
architecture advice and external oversight when useful; ordinary local work needs no mandatory
ChatGPT handoff. Reviewer can provide independent local diff review.

Technical model, reasoning, service-tier and concurrency defaults have one source of truth:
[project config](../.codex/config.toml) and the named files in [.codex/agents](../.codex/agents/).
Do not maintain a second model-selection table in instructions or change global settings to
implement this policy. Explicit task choices and higher-priority client/managed constraints
still apply. Changing a model or opening a chat does not renew or expand authorization.

## Selective delegation

Delegate only when an independent result materially helps with complexity, uncertainty, risk
or elapsed time enough to justify total token and coordination cost. Do small, clear tasks
directly. Do not run all roles for every task or repeat an investigation already sufficient
for the decision.

- [Explorer](../.codex/agents/explorer.toml): narrow read-only code, docs, dependency and test discovery.
- [Reviewer](../.codex/agents/reviewer.toml): independent read-only review of an exact diff with evidence.
- [Expert](../.codex/agents/expert.toml): one difficult diagnostic, architectural, security,
  migration or infrastructure question; analysis by default.

Only the main Codex delegates. No nested delegation. Pass the Hookah task identity, physical
root, verified commit/diff, precise question, relevant paths, authorization boundaries and
expected output. Each handoff follows the existing identity gate. Use focused context instead
of forwarding the entire history when the client supports it.

Subagents return compact conclusions, file/line or command evidence, uncertainty and a next
action; distinguish static inspection from executed checks. The main Codex evaluates findings
before acting. It may reject unsupported findings or seek a focused clarification without
starting another audit.

Read-only analyses may overlap. Expert may implement only on explicit delegation by the main
Codex within already authorized scope, with exclusive ownership of named files. The main
Codex and other agents must not edit those files concurrently; review a stable diff. Avoid
worktrees unless isolation provides a concrete benefit and is authorized.

## Client boundaries

Project configuration requires a trusted project. CLI flags, explicit session choices and
managed requirements may override defaults. Verify effective settings when diagnosing a
configuration mismatch; a valid TOML file alone does not prove a running chat uses it.

The configured concurrency limit counts open spawned-agent threads, excluding the main agent.
Finish/close or reuse agent threads through supported client controls before exceeding it.
Respect any lower runtime limit. Do not probe the limit by deliberately over-spawning.

Custom agents inherit parent permissions and service tier. Explorer/Reviewer read-only
instructions do not create separate sandboxes. Do not put ineffective sandbox or approval
overrides in role files. If the current client cannot select a named role, report that limit;
an explicitly configured role/model pilot is not proof of automatic role-file loading.

Do not assume edits reconfigure a running Desktop chat. When a new chat is needed, carry only
the task boundary and applicable evidence, repeat the identity gate, and verify role/model/
reasoning/concurrency there. Do not bypass client restrictions or interrupt an executing
mutation/rollback to switch models. Existing Skills, commands and the deployment runbook
remain the execution paths; no separate orchestrator is needed.

## Official references — checked 2026-11-28

- [Subagents and custom agent schema](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- [Configuration layers](https://learn.chatgpt.com/docs/config-file/config-basic)
- [Models and client selection](https://learn.chatgpt.com/docs/models)
- [Customization and Skills](https://learn.chatgpt.com/docs/customization/overview)

These describe supported mechanisms; the project configuration defines the agreed defaults.
