import { codeOf, type Segment, segments } from './shell'

// MARK: Secrets (EMI-533)

// Commands whose only job is to show what they are given: a secret piped into one of them reaches the transcript.
const PRINTERS = new Set(['cat', 'jq', 'yq', 'tee', 'head', 'tail', 'less', 'more', 'grep', 'rg', 'sed', 'awk', 'base64', 'xxd', 'od', 'hexdump', 'echo', 'printf', 'column', 'sort', 'uniq', 'cut', 'tr', 'fold', 'nl'])

// A variable named for a secret: API_KEY, GH_TOKEN, db_password. A bare KEY is too often a loop variable.
const SECRET_NAME = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)(?:$|_)|^(?:TOKEN|SECRET|PASSWORD)$/i

const SAFE_PATTERN =
  'Read it into a variable inside a script and use it from there (key=$(security find-generic-password -s NAME -w); curl -H "Authorization: Bearer $key" …), or pipe it straight into the command that needs it (… | docker login --password-stdin). Never print it. If Emil wants to see the value himself, he can run the command with ! in the prompt.'

/** Why a command would print a secret into the transcript, or null when it would not. */
export function secretRefusal(command: string): string | null {
  for (const segment of segments(command)) {
    const why = keychainPrint(segment) ?? kubectlSecretPrint(segment) ?? echoedSecret(segment)
    if (why !== null) return `guards: ${why} Nothing ran. ${SAFE_PATTERN}`
  }
  return null
}

// What happens to a command's output: captured into a variable, piped into a command that uses it, or printed.
function printed(segment: Segment): boolean {
  if (segment.captured || segment.redirected) return false
  return segment.pipedTo === null || PRINTERS.has(segment.pipedTo)
}

function keychainPrint(segment: Segment): string | null {
  if (segment.name !== 'security' || !/^find-(?:generic|internet)-password$/.test(segment.words[1] ?? '')) return null
  if (!segment.words.some(word => word === '-w' || word === '-g')) return null
  return printed(segment) ? 'this prints a keychain password (security find-…-password -w) into the transcript.' : null
}

function kubectlSecretPrint(segment: Segment): string | null {
  if (segment.name !== 'kubectl') return null
  const words = segment.words
  const get = words.indexOf('get')
  if (get < 0 || !words.slice(get + 1).some(word => /^secrets?(?:\/|$)/.test(word))) return null
  const output = words.findIndex(word => /^(?:-o|--output)(?:=|$)/.test(word) || /^-o\w/.test(word))
  if (output < 0) return null
  const format = (words[output]?.match(/^(?:-o|--output)=?(.+)$/)?.[1] ?? words[output + 1] ?? '').toLowerCase()
  if (!/^(?:json|yaml|jsonpath|go-template)/.test(format)) return null
  if (segment.captured || segment.redirected) return null
  // A parser that picks one field (perl, python) prints what it is told to; one that prints what it gets doesn't.
  if (segment.pipedTo !== null && !PRINTERS.has(segment.pipedTo)) return null
  // Listing the keys of a secret shows no value.
  if (segment.pipedTo === 'jq' && /\bkeys\b|\blength\b/.test(segment.pipedRaw)) return null
  return 'this prints a Kubernetes secret\'s values (kubectl get secret -o ' + format.split(/[={]/)[0] + ') into the transcript.'
}

function echoedSecret(segment: Segment): string | null {
  if (segment.name !== 'echo' && segment.name !== 'printf') return null
  // Single-quoted text is not expanded.
  const expanded = segment.raw.replace(/'[^']*'/g, '')
  // ${NAME:+set} prints only whether it is set; ${#NAME} only its length.
  for (const [, name, alt] of expanded.matchAll(/\$\{?([A-Za-z_]\w*)(:?\+)?/g)) {
    if (name === undefined || name.toUpperCase() === 'KEY' || alt !== undefined) continue
    if (SECRET_NAME.test(name) && printed(segment)) return `this prints $${name} into the transcript.`
  }
  return null
}

// MARK: The screen (EMI-535)

// The prefix that says Emil asked, in his own words, for this one command to take the screen.
const FOREGROUND_OK = /(?:^|\s)FOREGROUND_OK=1\s/

const BACKGROUND_PATH =
  'Test Mac apps without taking over Emil\'s screen: launch with open -g (or -g -j), drive the app through launch arguments or its own autopilot, capture one window with screencapture -l <window id> (or the app\'s own snapshot), and quit it when done. If Emil asked for this exact command in his own words, run it again with FOREGROUND_OK=1 in front.'

/** Why a command would take over Emil's screen, or null when it runs in the background. */
export function screenRefusal(command: string): string | null {
  if (FOREGROUND_OK.test(command)) return null
  for (const segment of segments(command)) {
    const why = foregroundOpen(segment) ?? uiScript(segment) ?? fullCapture(segment) ?? uiTests(segment)
    if (why !== null) return `guards: ${why} Nothing ran. ${BACKGROUND_PATH}`
  }
  return null
}

function foregroundOpen(segment: Segment): string | null {
  if (segment.name !== 'open') return null
  const words = segment.words.slice(1)
  const background = words.some(word => /^-[A-Za-z]*g[A-Za-z]*$/.test(word) && !word.startsWith('--'))
  const app = words.some((word, i) => /\.app\/?$/.test(word) || ((words[i - 1] === '-a' || words[i - 1] === '-b') && word !== ''))
  return app && !background ? 'open without -g brings the app to the front.' : null
}

function uiScript(segment: Segment): string | null {
  if (segment.name !== 'osascript') return null
  return /\bactivate\b|\bkeystroke\b|\bkey code\b|\bclick\b|frontmost\s+to\s+true/i.test(segment.raw)
    ? 'this AppleScript activates an app or types and clicks for Emil.'
    : null
}

function fullCapture(segment: Segment): string | null {
  if (segment.name !== 'screencapture') return null
  return segment.words.some(word => /^-[A-Za-z]*l/.test(word)) ? null : 'screencapture without -l <window id> captures (and may select on) the whole screen.'
}

function uiTests(segment: Segment): string | null {
  if (segment.name === 'cliclick') return 'cliclick moves Emil\'s mouse and types on his screen.'
  if (segment.name !== 'xcodebuild' || !segment.words.some(word => word === 'test' || word === 'test-without-building')) return null
  return /UITests?\b/i.test(segment.raw) ? 'XCUITest runs drive the app on Emil\'s screen.' : null
}

// MARK: Attribution (EMI-532)

const TRAILER = /co-authored-by:[^\n]*\b(?:claude|anthropic)\b|generated with \[?claude/gi
// Text just before a trailer that says not to add it.
const NEGATED = /\b(?:no|not|never|don'?t|without|remove|drop|strip|omit)\b[^.\n]{0,60}$/i
const START = String.raw`(?:^|[\n;&|(\x60]|\$\()\s*`
const PUBLISHES = new RegExp(`${START}(?:git(?:\\s+-C\\s+\\S+)?\\s+commit\\b|gh\\s+(?:pr|issue)\\s+(?:create|edit|comment|review)\\b)`)

// In a brief, only a trailer written out in full is one to copy; "count the Co-Authored-By: Claude trailers" is a task.
const FULL_TRAILER = /co-authored-by:[^\n<]*\b(?:claude|anthropic)\b[^\n<]*<[^>\n]*@anthropic\.com>|generated with \[claude code\]\(/gi

/** Whether the text adds a Claude co-author trailer or a "Generated with Claude" line, and doesn't say not to. */
export function hasAttribution(text: string, pattern: RegExp = TRAILER): boolean {
  for (const match of text.matchAll(pattern)) {
    if (!NEGATED.test(text.slice(Math.max(0, (match.index ?? 0) - 80), match.index))) return true
  }
  return false
}

const NO_ATTRIBUTION =
  'Attribution is off on purpose (attribution.commit and attribution.pr are empty in ~/.claude/settings.json): commits and PRs carry no Claude co-author trailer and no "Generated with Claude" line.'

/** Why a commit or PR command is refused for adding Claude attribution by hand, or null. */
export function attributionRefusal(command: string): string | null {
  if (!PUBLISHES.test(codeOf(command)) || !hasAttribution(command)) return null
  return `guards: this adds Claude attribution by hand. Nothing ran. ${NO_ATTRIBUTION} Remove those lines and run it again.`
}

/** Why a subagent brief is refused for telling it to add Claude attribution, or null. */
export function briefRefusal(prompt: string): string | null {
  if (!hasAttribution(prompt, FULL_TRAILER)) return null
  return `guards: this brief tells the subagent to add Claude attribution. Nothing was sent. ${NO_ATTRIBUTION} Remove that line from the brief.`
}

// MARK: Conveyor merges of stacked PRs (EMI-531)

/** A PR in Conveyor's review queue, from its id \`<owner>/<repo>#<number>\`. */
export type QueuedPr = { owner: string; repo: string; number: number }

export function parseQueueId(id: string): QueuedPr | null {
  const m = id.trim().match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/)
  return m === null ? null : { owner: m[1] as string, repo: m[2] as string, number: Number(m[3]) }
}

/** One GitHub stack, as GET /repos/{owner}/{repo}/stacks lists it. */
export type Stack = { open: boolean; pull_requests: { number: number; state: string }[] }

/**
 * The open PRs a merge of \`asked\` would take along without naming them: Conveyor merges a stacked PR with its
 * whole stack. Empty when every open PR of each stack touched is named.
 */
export function unnamedStackPrs(asked: number[], stacks: Stack[]): number[] {
  const missing = new Set<number>()
  for (const stack of stacks) {
    if (!stack.open) continue
    const open = stack.pull_requests.filter(pr => pr.state === 'open').map(pr => pr.number)
    if (!open.some(n => asked.includes(n))) continue
    for (const n of open) if (!asked.includes(n)) missing.add(n)
  }
  return [...missing].sort((a, b) => a - b)
}

export function stackRefusal(repo: string, asked: number[], missing: number[]): string {
  const list = missing.map(n => `#${n}`).join(', ')
  return [
    `guards: ${repo} ${asked.map(n => `#${n}`).join(', ')} is in a GitHub stack, and Conveyor's request_merge merges the whole stack: ${list} would merge too. Nothing was requested.`,
    `If Emil approved the whole stack, name every PR of it in ids. If he approved only part, take the rest out of the stack first (gh stack unstack, or retarget them), then request the merge.`,
  ].join(' ')
}

/** Reads the githubAccounts option: \`org=login\` pairs and \`*=login\`; the login for an org, or null. */
export function accountForOrg(option: unknown, org: string): string | null {
  if (typeof option !== 'string') return null
  let fallback: string | null = null
  for (const entry of option.split(/[,\n]/)) {
    const [where, login] = entry.split('=').map(part => part.trim())
    if (where === undefined || login === undefined || !/^[A-Za-z\d][A-Za-z\d-]{0,38}$/.test(login)) continue
    if (where.toLowerCase() === org.toLowerCase()) return login
    if (where === '*') fallback = login
  }
  return fallback
}

// MARK: Fable (EMI-537)

export const FABLE_NOTE =
  'This session runs on Fable. Emil\'s rule (CLAUDE.md, Models) is that Fable only advises; implementers, reviewers and workflows run on Opus or Sonnet, and only Emil can change the session model (/model). If you are the main session and the work here is orchestration (running subagents, workflows, implementers or reviewers), say once, in your first reply, that this session runs on Fable and that Opus would do the orchestration for less. Then carry on and do not repeat it. A subagent ignores this note.'

export function isFable(model: string): boolean {
  return /fable/i.test(model)
}
