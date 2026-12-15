import { Alert, Anchor, Button, Center, Loader, Stack, Text, TextInput } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { failureMessage } from '@/common/api-client'
import { CenteredCard } from '@/common/centered-card'
import { useSession } from '@/modules/session'

import { activateInvitation, previewInvitationQueryOptions } from '../api/invitation'
import { useLinkToken } from '../hooks/use-link-token'

type State =
  | { kind: 'loading' }
  | { kind: 'form'; email: string; name?: string }
  | { kind: 'expired' }
  | { kind: 'error'; status?: number }

const EXPIRED_TEXT =
  'Ссылка уже использована или срок её действия истёк. Попросите администратора отправить новое приглашение.'

/** Экран по одноразовой ссылке: активация доступа без пароля и вход в систему. */
export function InvitationActivationFlow() {
  const token = useLinkToken()
  const [expired, setExpired] = useState(false)
  const query = useQuery({
    ...previewInvitationQueryOptions(token ?? ''),
    enabled: token !== null,
  })

  let state: State
  if (!token || expired) {
    state = { kind: 'expired' }
  } else if (query.isPending || query.isFetching) {
    state = { kind: 'loading' }
  } else if (query.isError || !query.data) {
    state = { kind: 'error' }
  } else if (query.data.kind === 'valid') {
    state = { kind: 'form', email: query.data.email, name: query.data.name }
  } else if (query.data.kind === 'expired') {
    state = { kind: 'expired' }
  } else {
    state = { kind: 'error', status: query.data.status }
  }

  switch (state.kind) {
    case 'loading':
      return (
        <Center mih="60vh">
          <Loader aria-label="Проверяем ссылку" />
        </Center>
      )
    case 'expired':
      return (
        <CenteredCard title="Ссылка устарела" description={EXPIRED_TEXT}>
          <Anchor component={Link} to="/login">
            Перейти ко входу
          </Anchor>
        </CenteredCard>
      )
    case 'error':
      return (
        <CenteredCard title="Не удалось проверить ссылку">
          <Alert color="red" role="alert">
            {failureMessage(state.status)} Обновите страницу по ссылке из письма.
          </Alert>
        </CenteredCard>
      )
    case 'form':
      return (
        <CenteredCard
          title="Активация доступа"
          description={state.name ? `${state.name}, подтвердите приглашение, чтобы войти в Logos.` : undefined}
        >
          <ActivateForm
            token={token ?? ''}
            email={state.email}
            onExpired={() => setExpired(true)}
          />
        </CenteredCard>
      )
  }
}

function ActivateForm({
  token,
  email,
  onExpired,
}: {
  token: string
  email: string
  onExpired: () => void
}) {
  const { setSubject } = useSession()
  const navigate = useNavigate()
  const [failure, setFailure] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setFailure(null)
    setPending(true)
    try {
      const result = await activateInvitation(token)
      if (result.kind === 'success') {
        setSubject(result.subject)
        await navigate({ to: '/', replace: true })
        return
      }
      if (result.kind === 'expired') {
        onExpired()
        return
      }
      setFailure(failureMessage(result.status))
    } catch {
      setFailure(failureMessage())
    }
    setPending(false)
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <Stack gap="md">
        <TextInput label="Email" value={email} readOnly autoComplete="username" />
        <Text size="sm" c="dimmed">
          Пароль не нужен: после активации вы сможете входить по одноразовому коду на email.
        </Text>
        {failure && (
          <Alert color="red" role="alert">
            {failure}
          </Alert>
        )}
        <Button type="submit" loading={pending}>
          Активировать доступ
        </Button>
      </Stack>
    </form>
  )
}
