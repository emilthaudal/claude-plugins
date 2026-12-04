import type { EngineInterface, Register } from 'claude-code'
import { accountForOrg, attributionRefusal, briefRefusal, FABLE_NOTE, isFable, parseQueueId, type QueuedPr, type Stack, screenRefusal, secretRefusal, stackRefusal, unnamedStackPrs } from './rules'

export const register: Register = (on, options) => {
  // Every guard refuses with the reason and the safe way, and never rewrites the command: auto mode refuses any
  // call a hook changed after its review. A guard that fails lets the call through, as without the mod.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const reason = secretRefusal(e.command) ?? screenRefusal(e.command) ?? attributionRefusal(e.command)
    return reason === null ? next(e) : { deny: reason }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const reason = briefRefusal(e.prompt)
    return reason === null ? next(e) : { deny: reason }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__conveyor__request_merge' }, async ($, e, next) => {
    const ids = Array.isArray(e.ids) ? e.ids.filter((id): id is string => typeof id === 'string') : []
    const byRepo = new Map<string, QueuedPr[]>()
    for (const pr of ids.map(parseQueueId)) {
      if (pr === null) continue
      const key = `${pr.owner}/${pr.repo}`
      byRepo.set(key, [...(byRepo.get(key) ?? []), pr])
    }
    for (const [repo, prs] of byRepo) {
      const stacks = await stacksOf($, repo, accountForOrg(options.githubAccounts, repo.split('/')[0] as string))
      const asked = prs.map(pr => pr.number)
      const missing = unnamedStackPrs(asked, stacks)
      if (missing.length > 0) return { deny: stackRefusal(repo, asked, missing) }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // A session on Fable is told once, with the first prompt it gets on Fable, to say so when it orchestrates.
  // (prompt.context would put it in the first message, but a managed plugin answers that event before mods.)
  let toldFable = false
  on('prompt.submit', async ($, e, next) => {
    if (toldFable || e.isMeta === true || !isFable(await $.session.model())) return next(e)
    toldFable = true
    return next({ ...e, context: [...(e.context ?? []), FABLE_NOTE] })
  }).catch(($, e, next) => next(e))
}

/** The repo's stacks from GitHub; throws when they can't be read, so the merge request goes through unchecked. */
async function stacksOf($: EngineInterface, repo: string, account: string | null): Promise<Stack[]> {
  const env: Record<string, string> = {}
  if (account !== null) {
    const token = await $.process.run(['gh', 'auth', 'token', '--user', account], { timeoutMs: 10_000 })
    if (token.exitCode === 0 && token.stdout.trim() !== '') env.GH_TOKEN = token.stdout.trim()
  }
  const { exitCode, stdout } = await $.process.run(['gh', 'api', `repos/${repo}/stacks?per_page=100`], { env, timeoutMs: 15_000 })
  if (exitCode !== 0) throw new Error(`gh api repos/${repo}/stacks exited ${exitCode}`)
  return JSON.parse(stdout) as Stack[]
}
