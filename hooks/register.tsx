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
  const base = CHAT
  return {
    async get(path) {
      const res = await $.http.fetch(`${base}${path}`, {
        headers: { 'X-Token': t },
        timeoutMs,
      })
      return { ok: res.ok, status: res.status, body: parse(res.text) }
    },
    async post(path, body) {
      const res = await $.http.fetch(`${base}${path}`, {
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

async function send($: EngineInterface): Promise<void> {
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
): Promise<void> {
  await update($, currentIdAtom, () => id)
  await update($, currentAtom, () => null)
  if (id) void poll($)
}

type Part = { key: string; text: string; dim?: boolean; color?: string }

function cellParts(s: Status): Part[] {
  const parts: Part[] = []
  if (!s.routerUp) {
    parts.push({ key: 'main', text: 'ccr-route down' })
    return parts
  }
  parts.push({ key: 'name', text: 'ccr-route' })
  if (!s.uiOk) {
    parts.push({ key: 'ui', text: 'chat page down', color: 'warning' })
    return parts
  }
  if (!s.hasKey) {
    parts.push({ key: 'key', text: 'no key', color: 'warning' })
  } else if (s.models > 0) {
    parts.push({
      key: 'models',
      text: `${s.models} model${s.models === 1 ? '' : 's'}`,
      dim: true,
    })
  }
  if (s.busy > 0) {
    parts.push({ key: 'busy', text: `${s.busy} replying`, color: 'claude' })
  } else if (s.total > 0) {
    parts.push({
      key: 'total',
      text: `${s.total} chat${s.total === 1 ? '' : 's'}`,
      dim: true,
    })
  }
  return parts
}

function fitParts(parts: Part[], cols: number): Part[] {
  const kept: Part[] = []
  let used = 2
  for (const p of parts) {
    const w = p.text.length + 3
    if (used + w > cols) break
    kept.push(p)
    used += w
  }
  return kept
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

  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    const cols = e.props.maxColumns
    if (cols < 3) return next(e)
    const s = (await read($, status)) ?? EMPTY_STATUS
    const { Box, Text } = $.ui.resolve(e)
    const parts = fitParts(cellParts(s), cols)
    const dotColor = s.routerUp ? (s.uiOk ? 'success' : 'warning') : 'error'
    return (
      <Box gap={1}>
        <Text color={dotColor}>●</Text>
        {parts.map(p => (
          <Text
            key={p.key}
            color={p.color as never}
            dimColor={!p.color && p.dim}
          >
            {p.text}
          </Text>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select, Link } = $.ui.resolve(e)
    const s = (await read($, status)) ?? EMPTY_STATUS
    const list = (await read($, chatsAtom)) ?? []
    const modelList = (await read($, models)) ?? []
    const currentId = await read($, currentIdAtom)
    const detail = await read($, currentAtom)
    const draft = (await read($, draftAtom)) ?? ''
    const model = (await read($, modelAtom)) ?? ''
    const keyDraft = (await read($, keyDraftAtom)) ?? ''

    const t = await read($, token)
    const dotColor = s.routerUp ? (s.uiOk ? 'success' : 'warning') : 'error'

    const header = (
      <Box key="header" flexDirection="row" gap={1}>
        <Text color={dotColor}>●</Text>
        <Text bold>ccr-route</Text>
        <Text dimColor>
          {s.routerUp ? 'router up' : 'router down'}
          {s.uiOk && s.hasKey ? ` · ${s.models} models` : ''}
          {s.total > 0 ? ` · ${s.total} chat${s.total === 1 ? '' : 's'}` : ''}
          {s.busy > 0 ? ` · ${s.busy} replying` : ''}
        </Text>
        <Link href={`${CHAT}/${t ? `#token=${encodeURIComponent(t)}` : ''}`} label="browser" />
      </Box>
    )

    const error = s.error ? (
      <Text key="err" color="warning">
        {s.error}
      </Text>
    ) : null

    const keyForm =
      s.uiOk && !s.hasKey ? (
        <Box key="keyform" flexDirection="column" gap={1}>
          <Text dimColor>Paste the CCR client key, then save.</Text>
          <Input
            key="keyinput"
            placeholder="ccr-…"
            value={keyDraft}
            rows={1}
            submitLabel="save"
            onInput={v => update($, keyDraftAtom, () => v)}
            onSubmit={() => saveKey($)}
          />
          <Button key="keysave" variant="primary" onPress={() => saveKey($)}>
            Save key
          </Button>
        </Box>
      ) : null

    const chatRows = list.slice(0, 20).map(c => {
      const selected = c.id === currentId
      return (
        <Button
          key={`chat:${c.id}`}
          plain
          onPress={() => openChat($, c.id)}
        >
          <Box flexDirection="row" gap={1}>
            <Text color={c.busy ? 'claude' : undefined}>
              {selected ? '›' : ' '}
            </Text>
            <Text color={c.busy ? 'claude' : undefined} bold={selected}>
              {c.title || 'Untitled'}
            </Text>
            <Text dimColor>· {c.model}</Text>
            {c.busy && <Text color="claude">· replying</Text>}
          </Box>
        </Button>
      )
    })

    const chatList = (
      <Box key="chats" flexDirection="column" gap={0}>
        <Box flexDirection="row" gap={1}>
          <Text bold>Chats</Text>
          <Button key="newchat" plain onPress={() => openChat($, null)}>
            <Text color="suggestion">[new]</Text>
          </Button>
        </Box>
        {chatRows.length === 0 && <Text dimColor>No chats yet.</Text>}
        {chatRows}
      </Box>
    )

    const rows = Math.max(3, (e.viewport?.rows ?? 24) - 16)
    let thread: unknown = null
    if (currentId) {
      if (!detail) {
        thread = (
          <Text key="loading" dimColor>
            Loading…
          </Text>
        )
      } else {
        const tail = detail.messages.slice(-rows)
        const pieces: unknown[] = tail.map((m, i) => (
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
        ))
        if (detail.busy) {
          pieces.push(
            <Box key="partial" flexDirection="column">
              <Text bold color="claude">
                {detail.model}
              </Text>
              <Text>{detail.partial || 'Thinking…'}</Text>
            </Box>,
          )
        }
        thread = (
          <Box key="thread" flexDirection="column" gap={1}>
            <Box flexDirection="row" gap={1}>
              <Text bold>{detail.title || 'Untitled'}</Text>
              <Text dimColor>· {detail.model}</Text>
            </Box>
            {pieces as never}
          </Box>
        )
      }
    } else {
      thread = (
        <Text key="hint" dimColor>
          Pick a chat, or start a new one below.
        </Text>
      )
    }

    const canSend =
      s.hasKey && !!model && draft.trim().length > 0 && !detail?.busy
    const modelOptions = modelList.map(m => ({ label: m, value: m }))

    const composer =
      s.hasKey && modelOptions.length > 0 ? (
        <Box key="composer" flexDirection="column" gap={1}>
          <Select
            key="modelpick"
            label="Model"
            options={modelOptions}
            value={model || modelOptions[0]?.value}
            onSelect={v => update($, modelAtom, () => v)}
          />
          <Input
            key="draft"
            placeholder="Message a model"
            value={draft}
            rows={4}
            submitLabel="send"
            onInput={v => update($, draftAtom, () => v)}
            onSubmit={() => send($)}
          />
          <Box flexDirection="row" gap={1}>
            <Button
              key="send"
              variant="primary"
              onPress={() => send($)}
              dimColor={!canSend}
            >
              Send
            </Button>
            {detail?.busy && (
              <Button key="stop" onPress={() => stopCurrent($)}>
                Stop
              </Button>
            )}
            {currentId && (
              <Button key="close" onPress={() => openChat($, null)}>
                Close chat
              </Button>
            )}
            {s.hasKey && (
              <Button key="forget" onPress={() => forgetKey($)}>
                Forget key
              </Button>
            )}
          </Box>
        </Box>
      ) : null

    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {error}
        {keyForm}
        {chatList}
        {thread as never}
        {composer}
      </Box>
    )
  })
}
