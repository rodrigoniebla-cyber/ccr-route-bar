import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Chat, ChatDetail, Message, Status } from '../types'

const PANE = 'ccr-route'
const COMMAND = 'ccr-chat'

const ROUTER = 'http://127.0.0.1:3456'
const CHAT = 'http://127.0.0.1:3457'
const TOKEN_REL = '.ccr-route/ui-token'
const POLL_MS = 3000
const POLL_BUSY_MS = 1000
const PROBE_TIMEOUT_MS = 1500
const SEND_TIMEOUT_MS = 30000
const BAND_CHATS = 4

const EMPTY_STATUS: Status = {
  routerUp: false,
  uiOk: false,
  hasKey: false,
  base: null,
  models: 0,
  busy: 0,
  total: 0,
  error: 'starting…',
}

const status = atom(
  { plugin: 'ccr-route-bar', key: 'status' } as const,
  EMPTY_STATUS,
)
const token = atom({ plugin: 'ccr-route-bar', key: 'token' } as const, '')
const models = atom(
  { plugin: 'ccr-route-bar', key: 'models' } as const,
  [] as string[],
)
const chatsAtom = atom(
  { plugin: 'ccr-route-bar', key: 'chats' } as const,
  [] as Chat[],
)
const currentAtom = atom(
  { plugin: 'ccr-route-bar', key: 'current' } as const,
  null as ChatDetail | null,
)
const currentIdAtom = atom(
  { plugin: 'ccr-route-bar', key: 'currentId' } as const,
  null as string | null,
)
const modelAtom = atom(
  { plugin: 'ccr-route-bar', key: 'model' } as const,
  '',
)
const draftAtom = atom(
  { plugin: 'ccr-route-bar', key: 'draft' } as const,
  '',
)
const keyDraftAtom = atom(
  { plugin: 'ccr-route-bar', key: 'keyDraft' } as const,
  '',
)
const isHiddenAtom = atom(
  { plugin: 'ccr-route-bar', key: 'isHidden' } as const,
  false,
)

type Json = unknown

function parse(text: string): Json {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function readToken($: EngineInterface): Promise<string> {
  try {
    const home = await $.env.get('HOME')
    if (!home) return ''
    const text = await $.fs.read(`${home}/${TOKEN_REL}`)
    return text.trim()
  } catch {
    return ''
  }
}

type Api = {
  get: (path: string) => Promise<{ ok: boolean; status: number; body: Json }>
  post: (
    path: string,
    body: Record<string, unknown>,
  ) => Promise<{ ok: boolean; status: number; body: Json; error?: string }>
}

function api($: EngineInterface, t: string, timeoutMs = PROBE_TIMEOUT_MS): Api {
  return {
    async get(path) {
      const res = await $.http.fetch(`${CHAT}${path}`, {
        headers: { 'X-Token': t },
        timeoutMs,
      })
      return { ok: res.ok, status: res.status, body: parse(res.text) }
    },
    async post(path, body) {
      const res = await $.http.fetch(`${CHAT}${path}`, {
        method: 'POST',
        headers: {
          'X-Token': t,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        timeoutMs: SEND_TIMEOUT_MS,
      })
      const parsed = parse(res.text) as { error?: string } | null
      return {
        ok: res.ok,
        status: res.status,
        body: parsed,
        error: parsed?.error,
      }
    },
  }
}

async function poll($: EngineInterface): Promise<void> {
  const next: Status = {
    routerUp: false,
    uiOk: false,
    hasKey: false,
    base: null,
    models: 0,
    busy: 0,
    total: 0,
    error: null,
  }

  try {
    const res = await $.http.fetch(`${ROUTER}/health`, {
      timeoutMs: PROBE_TIMEOUT_MS,
    })
    next.routerUp = res.ok
    if (!res.ok) next.error = `router HTTP ${res.status}`
  } catch {
    next.error = 'router down'
  }

  const t = await readToken($)
  await update($, token, () => t)

  if (!t) {
    if (next.routerUp && !next.error) next.error = 'no ui token on disk'
    await update($, status, () => next)
    return
  }

  const u = api($, t)

  try {
    const h = await u.get('/api/health')
    if (h.ok) {
      const b = h.body as { hasKey?: unknown; base?: unknown } | null
      next.uiOk = true
      next.hasKey = !!b?.hasKey
      next.base = typeof b?.base === 'string' ? b.base : null
    } else if (h.status === 401) {
      next.error = next.error ?? 'token refused'
    } else {
      next.error = next.error ?? `chat HTTP ${h.status}`
    }
  } catch {
    next.error = next.error ?? 'chat down'
  }

  if (next.hasKey) {
    try {
      const m = await u.get('/api/models')
      if (m.ok) {
        const list = Array.isArray((m.body as { models?: unknown })?.models)
          ? ((m.body as { models?: string[] }).models ?? [])
          : []
        next.models = list.length
        await update($, models, () => list)
        const picked = await read($, modelAtom)
        if (!picked && list.length > 0) {
          await update($, modelAtom, () => list[0] ?? '')
        }
      }
    } catch {
      /* non-fatal */
    }
  } else {
    await update($, models, () => [])
  }

  try {
    const c = await u.get('/api/chats')
    if (c.ok) {
      const rawList = Array.isArray((c.body as { chats?: unknown })?.chats)
        ? ((c.body as { chats?: unknown[] }).chats ?? [])
        : []
      const list: Chat[] = []
      for (const raw of rawList) {
        if (typeof raw !== 'object' || raw === null) continue
        const r = raw as Record<string, unknown>
        if (typeof r.id !== 'string') continue
        list.push({
          id: r.id,
          title: typeof r.title === 'string' ? r.title : 'Untitled',
          model: typeof r.model === 'string' ? r.model : '',
          busy: r.busy === true,
        })
      }
      next.total = list.length
      next.busy = list.filter(x => x.busy).length
      await update($, chatsAtom, () => list)

      const cur = await read($, currentIdAtom)
      if (cur && !list.some(x => x.id === cur)) {
        await update($, currentIdAtom, () => null)
        await update($, currentAtom, () => null)
      }
    }
  } catch {
    /* non-fatal */
  }

  const cur = await read($, currentIdAtom)
  if (cur) {
    try {
      const d = await u.get(`/api/chat?id=${encodeURIComponent(cur)}`)
      if (d.ok) {
        const r = d.body as Record<string, unknown> | null
        if (r && typeof r.id === 'string') {
          const rawMsgs = Array.isArray(r.messages) ? r.messages : []
          const msgs: Message[] = []
          for (const m of rawMsgs) {
            if (typeof m !== 'object' || m === null) continue
            const mr = m as Record<string, unknown>
            const role =
              mr.role === 'user' || mr.role === 'error'
                ? mr.role
                : 'assistant'
            msgs.push({
              role,
              author:
                typeof mr.author === 'string' ? mr.author : String(mr.role),
              model: typeof mr.model === 'string' ? mr.model : undefined,
              content: typeof mr.content === 'string' ? mr.content : '',
              note: typeof mr.note === 'string' ? mr.note : undefined,
            })
          }
          const detail: ChatDetail = {
            id: r.id,
            title: typeof r.title === 'string' ? r.title : 'Untitled',
            model: typeof r.model === 'string' ? r.model : '',
            busy: r.busy === true,
            partial: typeof r.partial === 'string' ? r.partial : '',
            messages: msgs,
          }
          await update($, currentAtom, () => detail)
        }
      } else if (d.status === 404) {
        await update($, currentIdAtom, () => null)
        await update($, currentAtom, () => null)
      }
    } catch {
      /* non-fatal */
    }
  }

  await update($, status, () => next)
}

async function loop($: EngineInterface): Promise<void> {
  for (;;) {
    await poll($)
    const chats = (await read($, chatsAtom)) ?? []
    const anyBusy = chats.some(c => c.busy)
    try {
      await $.clock.sleep(anyBusy ? POLL_BUSY_MS : POLL_MS)
    } catch {
      return
    }
  }
}

async function send(
  $: EngineInterface,
  openPane = false,
): Promise<void> {
  const t = await read($, token)
  if (!t) return
  const prompt = (await read($, draftAtom)) ?? ''
  if (!prompt.trim()) return
  const model = (await read($, modelAtom)) ?? ''
  if (!model) return
  const chatId = await read($, currentIdAtom)

  await update($, draftAtom, () => '')

  const u = api($, t)
  const r = await u.post('/api/send', {
    chat_id: chatId ?? undefined,
    model,
    prompt,
  })
  if (r.ok) {
    const b = r.body as { id?: unknown } | null
    if (typeof b?.id === 'string') {
      await update($, currentIdAtom, () => b.id as string)
    }
    if (openPane) void $.ui.open({ id: PANE, title: 'ccr-route' })
    void poll($)
  } else {
    await update(
      $,
      status,
      s =>
        ({ ...s, error: r.error ?? `send HTTP ${r.status}` }) as Status,
    )
    await update($, draftAtom, () => prompt)
  }
}

async function stopCurrent($: EngineInterface): Promise<void> {
  const t = await read($, token)
  const id = await read($, currentIdAtom)
  if (!t || !id) return
  await api($, t).post('/api/stop', { id })
  void poll($)
}

async function saveKey($: EngineInterface): Promise<void> {
  const t = await read($, token)
  if (!t) return
  const key = (await read($, keyDraftAtom)) ?? ''
  if (!key.trim()) return
  const r = await api($, t).post('/api/key', { key: key.trim() })
  await update($, keyDraftAtom, () => '')
  if (r.ok) void poll($)
  else
    await update(
      $,
      status,
      s => ({ ...s, error: r.error ?? `key HTTP ${r.status}` }) as Status,
    )
}

async function forgetKey($: EngineInterface): Promise<void> {
  const t = await read($, token)
  if (!t) return
  await api($, t).post('/api/key', { key: '' })
  void poll($)
}

async function openChat(
  $: EngineInterface,
  id: string | null,
  openPane = true,
): Promise<void> {
  await update($, currentIdAtom, () => id)
  await update($, currentAtom, () => null)
  if (openPane) void $.ui.open({ id: PANE, title: 'ccr-route' })
  if (id) void poll($)
}

function dotFor(s: Status): string {
  return s.routerUp ? (s.uiOk ? 'success' : 'warning') : 'error'
}

function headline(s: Status): string {
  if (!s.routerUp) return 'router down'
  if (!s.uiOk) return 'chat server unreachable'
  if (!s.hasKey) return 'add your CCR key below to start'
  if (s.busy > 0) return `${s.busy} replying`
  if (s.total > 0) return 'ready'
  return 'ready · no chats yet'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Open the ccr-route chat pane',
    })
    void loop($)
    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    await $.ui.open({ id: PANE, title: 'ccr-route', focus: true })
    return { text: 'ccr-route pane opened.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    if (await read($, isHiddenAtom)) return next(e)

    const { Box, Text, Button, Input, Select, Link } = $.ui.resolve(e)
    const s = (await read($, status)) ?? EMPTY_STATUS
    const list = (await read($, chatsAtom)) ?? []
    const modelList = (await read($, models)) ?? []
    const t = (await read($, token)) ?? ''
    const draft = (await read($, draftAtom)) ?? ''
    const model = (await read($, modelAtom)) ?? ''
    const keyDraft = (await read($, keyDraftAtom)) ?? ''
    const currentId = await read($, currentIdAtom)

    const dotColor = dotFor(s)
    const line = headline(s)
    const href = t ? `${CHAT}/#token=${encodeURIComponent(t)}` : `${CHAT}/`
    const recent = list.slice(0, BAND_CHATS)
    const canSend = s.hasKey && model.length > 0 && draft.trim().length > 0

    return (
      <Box
        flexDirection="column"
        gap={1}
        borderStyle="round"
        borderColor="subtle"
        paddingX={1}
      >
        <Box flexDirection="row" gap={1}>
          <Text color={dotColor}>●</Text>
          <Text bold>ccr-route</Text>
          <Text dimColor>· {line}</Text>
          {s.error && s.error !== line && (
            <Text color="warning">· {s.error}</Text>
          )}
          <Box flexGrow={1} />
          <Link href={href} label="open in browser ↗" />
          <Button
            key="openpane"
            plain
            onPress={() =>
              $.ui.open({ id: PANE, title: 'ccr-route', focus: true })
            }
          >
            <Text color="suggestion">open pane</Text>
          </Button>
          <Button
            key="hide"
            plain
            onPress={() => update($, isHiddenAtom, () => true)}
          >
            <Text dimColor>hide</Text>
          </Button>
        </Box>

        <Box flexDirection="row" gap={2}>
          <Box flexDirection="row" gap={1}>
            <Text color={s.routerUp ? 'success' : 'error'}>●</Text>
            <Text dimColor>router</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            <Text color={s.hasKey ? 'success' : 'warning'}>
              {s.hasKey ? '●' : '○'}
            </Text>
            <Text dimColor>key</Text>
          </Box>
          {s.hasKey && (
            <Box flexDirection="row" gap={1}>
              <Text color="suggestion">◆</Text>
              <Text dimColor>
                {s.models} {s.models === 1 ? 'model' : 'models'}
              </Text>
            </Box>
          )}
          <Box flexDirection="row" gap={1}>
            <Text color="subtle">■</Text>
            <Text dimColor>
              {s.total} {s.total === 1 ? 'chat' : 'chats'}
            </Text>
          </Box>
          {s.busy > 0 && (
            <Box flexDirection="row" gap={1}>
              <Text color="claude">●</Text>
              <Text color="claude">{s.busy} replying</Text>
            </Box>
          )}
        </Box>

        {s.uiOk && !s.hasKey && (
          <Box flexDirection="row" gap={1}>
            <Text dimColor>ccr key</Text>
            <Input
              key="keyinput"
              placeholder="paste your CCR key…"
              value={keyDraft}
              rows={1}
              onInput={v => update($, keyDraftAtom, () => v)}
              onSubmit={() => saveKey($)}
            />
            <Button
              key="savekey"
              variant="primary"
              onPress={() => saveKey($)}
            >
              Save
            </Button>
          </Box>
        )}

        {recent.length > 0 && (
          <Box flexDirection="column">
            {recent.map(c => {
              const selected = c.id === currentId
              return (
                <Button
                  key={`chat:${c.id}`}
                  plain
                  onPress={() => openChat($, c.id)}
                >
                  <Box flexDirection="row" gap={1}>
                    <Text
                      color={
                        c.busy
                          ? 'claude'
                          : selected
                            ? 'suggestion'
                            : 'subtle'
                      }
                    >
                      {c.busy ? '●' : selected ? '›' : '○'}
                    </Text>
                    <Text
                      color={c.busy ? 'claude' : undefined}
                      bold={selected}
                    >
                      {c.title || 'Untitled'}
                    </Text>
                    <Box flexGrow={1} />
                    <Text dimColor>{c.model}</Text>
                    {c.busy && <Text color="claude"> · replying</Text>}
                  </Box>
                </Button>
              )
            })}
          </Box>
        )}

        {s.hasKey && (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" gap={1}>
              {modelList.length > 0 && (
                <Select
                  key="modelpick"
                  options={modelList.map(m => ({ label: m, value: m }))}
                  value={model || modelList[0]}
                  onSelect={v => update($, modelAtom, () => v)}
                />
              )}
              <Input
                key="draft"
                placeholder={
                  currentId
                    ? 'reply to this chat…'
                    : 'message a model — starts a new chat'
                }
                value={draft}
                rows={1}
                onInput={v => update($, draftAtom, () => v)}
                onSubmit={() => send($, true)}
              />
              <Button
                key="sendbtn"
                variant="primary"
                onPress={() => send($, true)}
                dimColor={!canSend}
              >
                Send
              </Button>
            </Box>
            <Box flexDirection="row" gap={2}>
              <Button
                key="newchat"
                plain
                onPress={() => openChat($, null, false)}
              >
                <Text color="suggestion">+ new chat</Text>
              </Button>
              {currentId && (
                <Button key="stop" plain onPress={() => stopCurrent($)}>
                  <Text color="warning">stop reply</Text>
                </Button>
              )}
              <Box flexGrow={1} />
              <Button key="forget" plain onPress={() => forgetKey($)}>
                <Text dimColor>forget key</Text>
              </Button>
            </Box>
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const s = (await read($, status)) ?? EMPTY_STATUS
    const detail = await read($, currentAtom)
    const currentId = await read($, currentIdAtom)
    const dotColor = dotFor(s)
    const line = headline(s)

    const rows = Math.max(3, (e.viewport?.rows ?? 24) - 6)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <Text color={dotColor}>●</Text>
          <Text bold>ccr-route</Text>
          <Text dimColor>· {line}</Text>
        </Box>
        {currentId && detail ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" gap={1}>
              <Text bold>{detail.title || 'Untitled'}</Text>
              <Text dimColor>· {detail.model}</Text>
              <Button key="back" plain onPress={() => openChat($, null, false)}>
                <Text color="suggestion">[back]</Text>
              </Button>
              {detail.busy && (
                <Button key="stop" plain onPress={() => stopCurrent($)}>
                  <Text color="warning">[stop]</Text>
                </Button>
              )}
            </Box>
            {detail.messages.slice(-rows).map((m, i) => (
              <Box key={`m:${i}`} flexDirection="column">
                <Text
                  bold
                  color={
                    m.role === 'error'
                      ? 'error'
                      : m.role === 'user'
                        ? 'success'
                        : 'claude'
                  }
                >
                  {m.role === 'user' ? 'You' : m.author}
                  {m.model ? ` · ${m.model}` : ''}
                </Text>
                <Text>{m.content}</Text>
                {m.note && <Text dimColor>{m.note}</Text>}
              </Box>
            ))}
            {detail.busy && (
              <Box flexDirection="column">
                <Text bold color="claude">
                  {detail.model}
                </Text>
                <Text>{detail.partial || 'Thinking…'}</Text>
              </Box>
            )}
          </Box>
        ) : currentId ? (
          <Text dimColor>Loading…</Text>
        ) : (
          <Text dimColor>
            Pick a chat from the bar above the prompt, or type to start a new one.
          </Text>
        )}
      </Box>
    )
  })
}
