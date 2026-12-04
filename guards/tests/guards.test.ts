import { expect, test, type TestBody } from 'claude-code/testing'
import { attributionRefusal, briefRefusal, hasAttribution, screenRefusal, secretRefusal, type Stack, unnamedStackPrs, accountForOrg, parseQueueId } from '../hooks/rules'
import { codeOf, segments } from '../hooks/shell'

const refused = (why: string | null) => why !== null

// MARK: Reading commands

test('the code view keeps every offset of the command', async () => {
  const command = `x=$(security find-generic-password -s a -w) && echo "hi $x" | tee 'f' # done\ncat <<'EOF'\nbody\nEOF\n`
  expect(codeOf(command).length).toBe(command.length)
})

test('splits a command line into simple commands, knowing pipes and captures', async () => {
  const parts = segments('FOO=1 a b | c && d "e f" ; x=$(g h) > out')
  expect(parts.map(p => p.name)).toEqual(['a', 'c', 'd', 'g'])
  expect(parts[0]?.pipedTo).toBe('c')
  expect(parts[2]?.words).toEqual(['d', 'e f'])
  expect(parts[3]?.captured).toBe(true)
  expect(segments('kubectl get x 2>&1 | perl -ne p')[0]?.pipedTo).toBe('perl')
})

// MARK: Secrets

test('refuses printing a keychain password', async () => {
  expect(refused(secretRefusal('security find-generic-password -s split-admin -w'))).toBe(true)
  expect(refused(secretRefusal('security find-generic-password -s k -w | cat'))).toBe(true)
})

test('lets a keychain password be captured or piped into the command that uses it', async () => {
  expect(secretRefusal('key=$(security find-generic-password -s k -w); curl -H "Authorization: $key" x')).toBe(null)
  expect(secretRefusal('security find-generic-password -s k -w | docker login --password-stdin')).toBe(null)
  expect(secretRefusal('security find-generic-password -s k')).toBe(null)
  expect(secretRefusal('security find-generic-password -s k -w > /tmp/k')).toBe(null)
})

test('refuses printing a Kubernetes secret, in any output form', async () => {
  for (const command of [
    'kubectl get secret rma-platform-api-secrets -o json',
    'kubectl -n x get secrets/api -oyaml',
    "kubectl get secret api -o jsonpath='{.data.pw}' | base64 -d",
    'kubectl get secret api --output=json | jq .data',
  ]) expect(refused(secretRefusal(command))).toBe(true)
})

test('lets Kubernetes secrets be listed, described, captured, or their keys read', async () => {
  expect(secretRefusal('kubectl get secrets -n x')).toBe(null)
  expect(secretRefusal('kubectl describe secret api')).toBe(null)
  expect(secretRefusal("pw=$(kubectl get secret api -o jsonpath='{.data.pw}' | base64 -d)")).toBe(null)
  expect(secretRefusal("kubectl get secret api -o json | jq '.data | keys'")).toBe(null)
})

test('refuses echoing a variable named for a secret, but not its length or a quoted name', async () => {
  expect(refused(secretRefusal('echo "$API_KEY"'))).toBe(true)
  expect(refused(secretRefusal('printf "%s\\n" ${GH_TOKEN}'))).toBe(true)
  expect(secretRefusal('echo ${#API_KEY}')).toBe(null)
  expect(secretRefusal("echo 'set $API_KEY first'")).toBe(null)
  expect(secretRefusal('echo $PWD $HOME')).toBe(null)
  expect(secretRefusal('printf %s "$TOKEN" | gh auth login --with-token')).toBe(null)
  expect(secretRefusal('echo "${MANDRILL_KEY:+set}"')).toBe(null)
  expect(secretRefusal('for KEY in a b; do echo "$KEY"; done')).toBe(null)
  expect(refused(secretRefusal('echo "NPM_TOKEN: ${NPM_TOKEN:-no}"'))).toBe(true)
})

test('a secret command quoted in a commit message is text, not a call', async () => {
  expect(secretRefusal("git commit -m 'never run security find-generic-password -w'")).toBe(null)
  expect(secretRefusal("cat <<'EOF'\nkubectl get secret a -o json\nEOF")).toBe(null)
})

// MARK: The screen

test('refuses opening an app in front, and allows it in the background', async () => {
  expect(refused(screenRefusal('open -a Prism'))).toBe(true)
  expect(refused(screenRefusal('open ~/Applications/Prism.app'))).toBe(true)
  expect(refused(screenRefusal('cd mac && open "build/Prism Dev.app" --args --fixture x'))).toBe(true)
  expect(screenRefusal('open -g -a Prism')).toBe(null)
  expect(screenRefusal('open -gj build/Prism.app --args --autopilot')).toBe(null)
  expect(screenRefusal('open docs/readme.md')).toBe(null)
})

test('refuses AppleScript that activates, types or clicks, and allows quitting', async () => {
  expect(refused(screenRefusal(`osascript -e 'tell application "Prism" to activate'`))).toBe(true)
  expect(refused(screenRefusal(`osascript -e 'tell application "System Events" to keystroke "n" using command down'`))).toBe(true)
  expect(screenRefusal(`osascript -e 'tell application "Prism" to quit'`)).toBe(null)
})

test('refuses full-screen captures and UI test runs', async () => {
  expect(refused(screenRefusal('screencapture -x /tmp/s.png'))).toBe(true)
  expect(screenRefusal('screencapture -x -l 1234 /tmp/s.png')).toBe(null)
  expect(screenRefusal('screencapture -l1234 /tmp/s.png')).toBe(null)
  expect(refused(screenRefusal('xcodebuild test -scheme Prism -only-testing:PrismUITests'))).toBe(true)
  expect(screenRefusal('xcodebuild test -scheme Prism -only-testing:PrismTests')).toBe(null)
  expect(refused(screenRefusal('cliclick c:10,10'))).toBe(true)
})

test('FOREGROUND_OK=1 lets one command take the screen', async () => {
  expect(screenRefusal('FOREGROUND_OK=1 open -a Prism')).toBe(null)
})

// MARK: Attribution

test('refuses a commit or PR that adds Claude attribution by hand', async () => {
  expect(refused(attributionRefusal('git commit -m "Fix it\n\nCo-Authored-By: Claude <noreply@anthropic.com>"'))).toBe(true)
  expect(refused(attributionRefusal("gh pr create --title x --body '🤖 Generated with [Claude Code](https://claude.com/claude-code)'"))).toBe(true)
  expect(refused(attributionRefusal("git commit -F - <<'EOF'\nx\n\nco-authored-by: claude opus <a@b>\nEOF"))).toBe(true)
})

test('lets other commits, other co-authors and mentions of Claude through', async () => {
  expect(attributionRefusal('git commit -m "Co-Authored-By: Ada <ada@example.com>"')).toBe(null)
  expect(attributionRefusal('git commit -m "Teach the desk to ask Claude less"')).toBe(null)
  expect(attributionRefusal('echo "Co-Authored-By: Claude" >> notes.md')).toBe(null)
})

test('refuses a brief that asks for attribution, not one that forbids it', async () => {
  expect(refused(briefRefusal('Commit with a Co-Authored-By: Claude <noreply@anthropic.com> trailer.'))).toBe(true)
  expect(briefRefusal('Do not add a Co-Authored-By: Claude <noreply@anthropic.com> trailer to commits.')).toBe(null)
  expect(briefRefusal('List the repos built agent-first (Co-Authored-By: Claude trailers — count them).')).toBe(null)
  expect(hasAttribution('never add "Generated with Claude Code"')).toBe(false)
})

// MARK: Conveyor stacks

const STACKS: Stack[] = [
  { open: true, pull_requests: [{ number: 182, state: 'open' }, { number: 185, state: 'open' }, { number: 187, state: 'open' }] },
  { open: false, pull_requests: [{ number: 170, state: 'closed' }] },
  { open: true, pull_requests: [{ number: 160, state: 'closed' }, { number: 161, state: 'open' }] },
]

test('a merge that names part of an open stack is refused with the rest named', async () => {
  expect(unnamedStackPrs([182], STACKS)).toEqual([185, 187])
  expect(unnamedStackPrs([182, 185, 187], STACKS)).toEqual([])
  expect(unnamedStackPrs([161], STACKS)).toEqual([])
  expect(unnamedStackPrs([200], STACKS)).toEqual([])
})

test('reads queue ids and the account option', async () => {
  expect(parseQueueId('whiteaway/rma-integration-service#182')).toEqual({ owner: 'whiteaway', repo: 'rma-integration-service', number: 182 })
  expect(parseQueueId('nope')).toBe(null)
  expect(accountForOrg('whiteaway=ada-work, *=ada', 'WhiteAway')).toBe('ada-work')
  expect(accountForOrg('whiteaway=ada-work, *=ada', 'other')).toBe('ada')
  expect(accountForOrg('', 'other')).toBe(null)
})

// MARK: Fable

function submits($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], model: string) {
  on('session.model', async () => ({ value: model }) as never)
  const seen: (readonly string[] | undefined)[] = []
  on('prompt.submit', async (_, e) => {
    seen.push(e.context)
    return { text: e.text, context: e.context } as never
  })
  return { seen, send: (text: string) => $.prompt.submit({ text }) }
}

test('a Fable session gets the note once, with its first prompt', async ($, on) => {
  const { seen, send } = submits($, on, 'claude-fable-5-2')
  await send('run the epic')
  await send('and then?')
  expect(seen[0]?.some(block => block.includes('runs on Fable'))).toBe(true)
  expect(seen[1]?.some(block => block.includes('runs on Fable')) ?? false).toBe(false)
})

test('an Opus session gets no note', async ($, on) => {
  const { seen, send } = submits($, on, 'claude-opus-5-5')
  await send('run the epic')
  expect(seen[0]?.some(block => block.includes('runs on Fable')) ?? false).toBe(false)
})
