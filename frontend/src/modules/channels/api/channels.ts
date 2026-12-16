import { queryOptions } from '@tanstack/react-query'

import { apiGet, apiPost, type ApiErrorBody } from '@/common/api-client'

export interface Channel {
  id: number
  can_reconnect: boolean
  provider: 'telegram' | 'vk'
  name: string | null
  bot_username: string | null
  status: 'connected' | 'error' | 'disconnected'
  error: 'token_invalid' | 'conflict' | null
  updated_at: string | null
}

export type Result<T> =
  | { kind: 'success'; value: T }
  | { kind: 'invalid-token' | 'permissions' | 'settings' | 'wrong-channel' }
  | { kind: 'already-connected' }
  | { kind: 'unavailable' }
  | { kind: 'unauthorized' }
  | { kind: 'failed'; status: number }

type Body = { channels?: Channel[]; channel?: Channel; bot_username?: string } & ApiErrorBody

function toResult<T>(status: number, data: Body | null, pick: (data: Body) => T | undefined) {
  const value = data ? pick(data) : undefined
  if (status === 200 && value !== undefined) {
    return { kind: 'success', value } as const
  }
  if (status === 422 && data?.field === 'permissions') return { kind: 'permissions' } as const
  if (status === 422 && data?.field === 'settings') return { kind: 'settings' } as const
  if (status === 422 && data?.field === 'channel_id') return { kind: 'wrong-channel' } as const
  if (status === 422 && data?.field === 'token') {
    return { kind: 'invalid-token' } as const
  }
  if (status === 409) {
    return { kind: 'already-connected' } as const
  }
  if (status === 502) {
    return { kind: 'unavailable' } as const
  }
  if (status === 401) {
    return { kind: 'unauthorized' } as const
  }
  return { kind: 'failed', status } as const
}

export async function getChannels(signal?: AbortSignal): Promise<Result<Channel[]>> {
  const response = await apiGet<Body>('/admin/channels', signal)
  return toResult(response.status, response.data, (data) => data.channels)
}

// Опрос раз в 10 с: сбой канала обнаруживает фоновый процесс бэкенда.
export const channelQueryOptions = queryOptions({
  queryKey: ['channel'],
  queryFn: ({ signal }) => getChannels(signal),
  refetchInterval: 10_000,
  retry: false,
})

export async function checkToken(provider: Channel['provider'], token: string): Promise<Result<string>> {
  const response = await apiPost<Body>(`/admin/channels/${provider}/check`, { token })
  return toResult(response.status, response.data, (data) => data.bot_username)
}

export async function connectChannel(provider: Channel['provider'], token: string, name: string, channel_id?: number): Promise<Result<Channel>> {
  const response = await apiPost<Body>(`/admin/channels/${provider}`, { token, name, channel_id })
  return toResult(response.status, response.data, (data) => data.channel)
}

export async function disconnectChannel(id: number): Promise<Result<Channel>> {
  const response = await apiPost<Body>(`/admin/channels/${id}/disconnect`)
  return toResult(response.status, response.data, (data) => data.channel)
}
