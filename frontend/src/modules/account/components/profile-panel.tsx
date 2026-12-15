import {
  Alert,
  Avatar,
  Box,
  Button,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core'
import { useState, type FormEvent, type ReactNode } from 'react'

import { failureMessage } from '@/common/api-client'
import { useSession, type Subject } from '@/modules/session'

import {
  changeName,
  requestEmailChange,
  type FieldErrors,
  type SaveResult,
} from '../api/account'

/** Профиль менеджера: имя и email (с подтверждением). */
export function ProfilePanel() {
  const { subject } = useSession()
  if (subject?.type !== 'manager') {
    return null
  }
  return (
    <Stack gap="xl">
      <Stack gap={4}>
        <Title order={1}>Профиль</Title>
        <Text c="dimmed">Личные данные учётной записи.</Text>
      </Stack>
      <div className="logos-profile-grid">
        <aside className="logos-profile-summary">
          <Avatar size={72} radius="xl" color="initials" name={subject.name} />
          <Stack gap={2}>
            <Text fz="xl" fw={600} style={{ overflowWrap: 'anywhere' }}>
              {subject.name}
            </Text>
            <Text size="sm" c="gray.4" style={{ overflowWrap: 'anywhere' }}>
              {subject.email}
            </Text>
          </Stack>
          <div className="logos-profile-tags">
            <span>Менеджер</span>
            <span>Доступ активен</span>
          </div>
          <Text size="sm" c="gray.4" lh={1.5}>
            Email меняется только после подтверждения по ссылке из письма.
          </Text>
        </aside>
        <Stack gap={0} style={{ borderTop: '2px solid var(--mantine-color-ink-6)' }}>
          <NameForm name={subject.name} />
          <EmailForm email={subject.email} />
        </Stack>
      </div>
    </Stack>
  )
}

/** Раздел настроек: название слева, форма справа; на телефоне — друг под другом. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box component="section" aria-label={title} className="logos-settings-row">
      <Title order={2}>{title}</Title>
      <Stack gap="md" maw={480}>
        {children}
      </Stack>
    </Box>
  )
}

/** Общая обработка отправки: ошибки полей, 401 → выход на вход, сбой связи. */
function useSubmit<T>(onSuccess: (value: T) => void) {
  const { setSubject } = useSession()
  const [pending, setPending] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [failure, setFailure] = useState<string | null>(null)

  async function submit(action: () => Promise<SaveResult<T>>) {
    setPending(true)
    setErrors({})
    setFailure(null)
    try {
      const result = await action()
      if (result.kind === 'success') {
        onSuccess(result.value)
      } else if (result.kind === 'invalid') {
        setErrors(result.errors)
      } else if (result.kind === 'unauthorized') {
        setSubject(null)
      } else {
        setFailure(failureMessage(result.status))
      }
    } catch {
      setFailure(failureMessage())
    }
    setPending(false)
  }

  return { pending, errors, setErrors, failure, submit }
}

function Failure({ message }: { message: string | null }) {
  return message ? (
    <Alert color="red" role="alert">
      {message}
    </Alert>
  ) : null
}

function NameForm({ name: initial }: { name: string }) {
  const { setSubject } = useSession()
  const [name, setName] = useState(initial)
  const [saved, setSaved] = useState(false)
  const { pending, errors, failure, submit } = useSubmit((subject: Subject) => {
    setSubject(subject)
    setSaved(true)
  })

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setSaved(false)
    void submit(() => changeName(name))
  }

  return (
    <Section title="Имя">
      <form onSubmit={handleSubmit} noValidate>
        <Stack gap="md">
          <TextInput
            label="Имя и фамилия"
            required
            maxLength={200}
            value={name}
            error={errors.name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          {saved && <Text size="sm" c="green.8">Имя сохранено.</Text>}
          <Failure message={failure} />
          <Button type="submit" loading={pending} w="fit-content">
            Сохранить
          </Button>
        </Stack>
      </form>
    </Section>
  )
}

function EmailForm({ email: current }: { email: string }) {
  const [email, setEmail] = useState('')
  const [pendingEmail, setPendingEmail] = useState<string | null>(null)
  const { pending, errors, failure, submit } = useSubmit((sentTo: string) => {
    setPendingEmail(sentTo)
    setEmail('')
  })

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void submit(() => requestEmailChange(email))
  }

  return (
    <Section title="Email">
      <Text size="sm">
        Текущий email: <b style={{ overflowWrap: 'anywhere' }}>{current}</b>
      </Text>
      {pendingEmail && (
        <Alert color="blue">
          Мы отправили ссылку на {pendingEmail}. Новый email начнёт работать после подтверждения,
          до этого входите по {current}. Ссылка действует 24 часа. Если письма нет, проверьте
          папку «Спам».
        </Alert>
      )}
      <form onSubmit={handleSubmit} noValidate>
        <Stack gap="md">
          <TextInput
            label="Новый email"
            type="email"
            autoComplete="email"
            required
            value={email}
            error={errors.email}
            onChange={(event) => setEmail(event.currentTarget.value)}
          />
          <Failure message={failure} />
          <Button type="submit" loading={pending} w="fit-content">
            Изменить email
          </Button>
        </Stack>
      </form>
    </Section>
  )
}

