export type Status = {
  routerUp: boolean
  uiOk: boolean
  hasKey: boolean
  base: string | null
  models: number
  busy: number
  total: number
  error: string | null
}

export type Chat = {
  id: string
  title: string
  model: string
  busy: boolean
}

export type Message = {
  role: 'user' | 'assistant' | 'error'
  author: string
  model?: string
  content: string
  note?: string
}

export type ChatDetail = {
  id: string
  title: string
  model: string
  busy: boolean
  partial: string
  messages: Message[]
}

declare module 'claude-code' {
  interface PluginState {
    'ccr-route-bar': {
      status: Status
      token: string
      models: string[]
      chats: Chat[]
      current: ChatDetail | null
      currentId: string | null
      model: string
      draft: string
      keyDraft: string
      isHidden: boolean
    }
  }
}
