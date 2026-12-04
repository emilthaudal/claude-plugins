# guards

Refuses a few commands before they run, each one a mistake that happened in a real session and that a note in
CLAUDE.md didn't stop. Every refusal says why and what to run instead. Nothing is rewritten, so auto mode reviews
exactly what runs, and a guard that fails lets the call through.

| Guard | Refuses | Instead |
| --- | --- | --- |
| Secrets | `security find-generic-password … -w` printed to the transcript; `kubectl get secret … -o json|yaml|jsonpath|go-template` printed (or piped into `jq`, `base64 -d`, `cat`); `echo`/`printf` of `$API_KEY`, `$GH_TOKEN`, `$DB_PASSWORD` and the like | Capture into a variable (`key=$(…)`) or pipe into the command that uses it (`… \| docker login --password-stdin`). `${KEY:+set}`, `${#KEY}` and `jq 'keys'` pass. |
| The screen | `open` of an app without `-g`; `osascript` that activates, types or clicks; `screencapture` without `-l <window id>`; XCUITest runs; `cliclick` | `open -g`, launch arguments or an autopilot, `screencapture -l`. When the person asked for that exact command, `FOREGROUND_OK=1` in front lets it run. |
| Attribution | `git commit`, `gh pr create|edit|comment` and `gh issue …` whose text carries a `Co-Authored-By: Claude` trailer or a "Generated with Claude" line; Agent briefs that spell such a trailer out | Leave it out: attribution is set (or turned off) in settings, not by hand. |
| Stacked merges | Conveyor's `request_merge` on a PR in an open GitHub stack when `ids` leave out other open PRs of that stack (Conveyor merges the whole stack) | Name every PR of the stack, or take the rest out of the stack first. |
| Fable | (adds, doesn't refuse) A session on Fable is told once, with its first prompt on Fable, to say so if it orchestrates | |

Why each exists: secrets EMI-533 (a `jq` parse error echoed a production secret), the screen EMI-535, attribution
EMI-532 (35 hand-written trailers in two weeks), stacked merges EMI-531 (a merge of one PR merged four), Fable EMI-537.

## Configure

`githubAccounts`: which gh login reads a repo's stacks, as `<org>=<login>` pairs and `*=<login>`. Empty uses the
active gh account.

```json
{ "pluginConfigs": { "guards": { "options": { "githubAccounts": "acme=me-work, *=me" } } } }
```

## Test

```
claude plugin validate guards
claude plugin test guards
```
