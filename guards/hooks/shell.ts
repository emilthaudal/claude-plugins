// How the guards read a shell command: which simple commands it runs, with their words as the shell will see them.
// The scanner is gh-account's (hooks/account.ts), kept as a copy so each mod installs on its own.

// MARK: Literal text

const blank = (text: string) => text.replace(/[^\n]/g, ' ')

// A heredoc operator and its delimiter; a quoted or escaped delimiter makes the body literal.
const HEREDOC = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?)([A-Za-z_][\w-]*))/

type Heredoc = { delimiter: string; tabs: boolean; literal: boolean }

/**
 * The command with the text the shell takes literally blanked out: comments, single-quoted strings, the bodies of
 * heredocs with a quoted delimiter, and the plain parts of double-quoted strings and other heredocs. `$(…)` and
 * backtick substitutions stay, since they run even inside double quotes.
 */
export function codeOf(command: string): string {
  return scan(command).code(null)
}

function scan(s: string) {
  let i = 0
  const heredocs: Heredoc[] = []

  // Shell code up to `stop` (the `)` of a `$(`, or the closing backtick), or the end.
  function code(stop: string | null): string {
    let out = ''
    let depth = 0
    while (i < s.length) {
      const c = s[i] as string
      if (c === stop && (stop !== ')' || depth === 0)) {
        i++
        return out
      }
      if (c === '\\') {
        out += s.slice(i, i + 2)
        i += 2
      } else if (c === "'") {
        const end = s.indexOf("'", i + 1)
        const next = end < 0 ? s.length : end + 1
        out += blank(s.slice(i, next))
        i = next
      } else if (c === '"') {
        i++
        out += ` ${quoted(false)} `
      } else if (c === '$' && s[i + 1] === '(') {
        i += 2
        out += `$(${code(')')})`
      } else if (c === '`') {
        i++
        out += `\`${code('`')}\``
      } else if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1] as string))) {
        const end = s.indexOf('\n', i)
        const next = end < 0 ? s.length : end
        out += blank(s.slice(i, next))
        i = next
      } else if (s.startsWith('<<<', i)) {
        out += '<<<'
        i += 3
      } else if (s.startsWith('<<', i)) {
        const m = HEREDOC.exec(s.slice(i))
        const op = m?.[0] ?? '<<'
        if (m !== null) {
          const literal = m[2] !== undefined || m[3] !== undefined || m[4] === '\\'
          heredocs.push({ delimiter: m[2] ?? m[3] ?? (m[5] as string), tabs: m[1] === '-', literal })
        }
        out += op
        i += op.length
      } else if (c === '\n') {
        i++
        out += `\n${bodies()}`
      } else {
        if (c === '(') depth++
        else if (c === ')') depth--
        out += c
        i++
      }
    }
    return out
  }

  // A double-quoted string's inside, from after its opening quote; with `toEnd`, all that is left (a heredoc body).
  function quoted(toEnd: boolean): string {
    let out = ''
    while (i < s.length) {
      const c = s[i] as string
      if (c === '"' && !toEnd) {
        i++
        return out
      }
      if (c === '\\') {
        out += blank(s.slice(i, i + 2))
        i += 2
      } else if (c === '$' && s[i + 1] === '(') {
        i += 2
        out += `$(${code(')')})`
      } else if (c === '`') {
        i++
        out += `\`${code('`')}\``
      } else {
        out += c === '\n' ? '\n' : ' '
        i++
      }
    }
    return out
  }

  // The bodies of the heredocs opened on the line that just ended, each up to and including its delimiter line.
  function bodies(): string {
    let out = ''
    for (const heredoc of heredocs.splice(0)) {
      const start = i
      let close = s.length
      while (i < s.length) {
        const end = s.indexOf('\n', i)
        const line = s.slice(i, end < 0 ? s.length : end)
        const at = i
        i = end < 0 ? s.length : end + 1
        if ((heredoc.tabs ? line.replace(/^\t+/, '') : line) === heredoc.delimiter) {
          close = at
          break
        }
      }
      const body = s.slice(start, close)
      out += (heredoc.literal ? blank(body) : scan(body).quoted(true)) + blank(s.slice(close, i))
    }
    return out
  }

  return { code, quoted }
}

// MARK: Simple commands

/** One simple command of a command line: its words, its raw text, and how its output leaves it. */
export type Segment = {
  /** The words, quotes removed; leading VAR=value assignments dropped. */
  words: string[]
  /** The command's own text, quotes and all. */
  raw: string
  /** The command word, without a path: `/usr/bin/open` is `open`. Empty for a bare assignment. */
  name: string
  /** Inside a `$(…)` or backtick substitution, so its output is captured, not printed. */
  captured: boolean
  /** The command its output is piped into, or null when it isn't piped. */
  pipedTo: string | null
  /** That command's own text, or empty. */
  pipedRaw: string
  /** Its standard output goes to a file (`>` or `>>`, not to /dev/stdout or /dev/stderr). */
  redirected: boolean
}

/** The simple commands a command line runs, in order, from what the shell treats as code (`codeOf`). */
export function segments(command: string): Segment[] {
  const code = codeOf(command)
  const out: Segment[] = []
  let start = 0
  let depth = 0
  let backtick = false
  let pipeFrom: Segment | null = null
  const end = (at: number, sep: string) => {
    const segment = segmentOf(command.slice(start, at), code.slice(start, at), depth > 0 || backtick)
    if (pipeFrom !== null) {
      pipeFrom.pipedTo = segment?.name ?? pipeFrom.pipedTo
      pipeFrom.pipedRaw = segment?.raw ?? ''
      pipeFrom = null
    }
    if (segment !== null) {
      out.push(segment)
      if (sep === '|') pipeFrom = segment
    }
  }
  for (let i = 0; i < code.length; i++) {
    const c = code[i] as string
    if (c === '\\') {
      i++
    } else if (c === '$' && code[i + 1] === '(') {
      end(i, '(')
      depth++
      start = ++i + 1
    } else if (c === ')' && depth > 0) {
      end(i, ')')
      depth--
      start = i + 1
    } else if (c === '`') {
      end(i, '`')
      backtick = !backtick
      start = i + 1
    } else if (c === '|' && code[i + 1] !== '|' && code[i - 1] !== '|' && code[i - 1] !== '>') {
      end(i, '|')
      start = i + 1
    } else if (c === '&' && (code[i - 1] === '>' || code[i - 1] === '<' || code[i + 1] === '>')) {
      // 2>&1, >&2 and &> are redirections, not separators.
    } else if (c === '\n' || c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      end(i, c)
      start = i + 1
    }
  }
  end(code.length, '')
  return out
}

function segmentOf(raw: string, code: string, captured: boolean): Segment | null {
  // Text the shell takes literally (a heredoc body, a quoted line of a message) runs nothing.
  if (code.trim() === '') return null
  const words = wordsOf(raw)
  while (words.length > 0 && /^[A-Za-z_]\w*=/.test(words[0] as string)) words.shift()
  if (words.length === 0) return null
  const first = words[0] ?? ''
  const name = first.slice(first.lastIndexOf('/') + 1)
  const redirected = /(?:^|[^\d&<>])>{1,2}\s*(?!&|\/dev\/std(?:out|err))\S/.test(code)
  return { words, raw, name, captured, pipedTo: null, pipedRaw: '', redirected }
}

/** The words of one simple command, quotes removed, as the shell splits them (no expansion). */
export function wordsOf(raw: string): string[] {
  const words: string[] = []
  let word: string | null = null
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] as string
    if (c === "'" || c === '"') {
      const close = raw.indexOf(c, i + 1)
      const stop = close < 0 ? raw.length : close
      word = (word ?? '') + raw.slice(i + 1, stop)
      i = stop
    } else if (c === '\\') {
      word = (word ?? '') + (raw[i + 1] ?? '')
      i++
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
    } else if (c === '<' || c === '>') {
      // A redirection ends the words that matter; its target is not an argument.
      break
    } else {
      word = (word ?? '') + c
    }
  }
  if (word !== null) words.push(word)
  return words
}
