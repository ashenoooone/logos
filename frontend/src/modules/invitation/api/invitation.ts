import { queryOptions } from '@tanstack/react-query'

import { apiPost } from '@/common/api-client'
import type { Subject } from '@/modules/session'

export type PreviewResult =
  | { kind: 'valid'; email: string; name?: string }
  | { kind: 'expired' }
  | { kind: 'failed'; status: number }

export type ActivateResult =
  | { kind: 'success'; subject: Subject }
  | { kind: 'expired' }
  | { kind: 'failed'; status: number }

export async function previewInvitation(
  token: string,
  signal?: AbortSignal,
): Promise<PreviewResult> {
  const response = await apiPost<{ email?: string; name?: string }>(
    '/invitations/preview',
    { token },
    signal,
  )
  if (response.status === 200 && response.data?.email) {
    return { kind: 'valid', email: response.data.email, name: response.data.name }
  }
  if (response.status === 410) {
    return { kind: 'expired' }
  }
  return { kind: 'failed', status: response.status }
}

export const previewInvitationQueryOptions = (token: string) =>
  queryOptions({
    queryKey: ['invitation', token],
    queryFn: ({ signal }) => previewInvitation(token, signal),
    retry: false,
    staleTime: Infinity,
  })

export async function activateInvitation(token: string): Promise<ActivateResult> {
  const response = await apiPost<{ subject?: Subject }>('/invitations/accept', { token })
  const data = response.data
  if (response.status === 200 && data?.subject) {
    return { kind: 'success', subject: data.subject }
  }
  if (response.status === 410) {
    return { kind: 'expired' }
  }
  return { kind: 'failed', status: response.status }
}
