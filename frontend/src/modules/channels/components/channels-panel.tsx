import { channelLabel } from '@/common/channel-label'
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  List,
  Loader,
  Paper,
  PasswordInput,
  SimpleGrid,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'

import { failureMessage } from '@/common/api-client'
import { useSession } from '@/modules/session'

import {
  channelQueryOptions,
  checkToken,
  connectChannel,
  disconnectChannel,
  type Channel,
  type Result,
} from '../api/channels'

const ERRORS: Record<NonNullable<Channel['error']>, string> = {
  token_invalid: 'Токен недействителен — новые сообщения не приходят.',
  conflict: 'Бот подключён к другому приложению — новые сообщения не приходят.',
}

function message(result: Exclude<Result<unknown>, { kind: 'success' | 'unauthorized' }>) {
  switch (result.kind) {
    case 'invalid-token':
      return 'Проверьте токен и права доступа к сообщениям.'
    case 'permissions':
      return 'ВК отклонил доступ к Long Poll. Создайте ключ с правами на управление сообществом, сообщения и документы.'
    case 'settings':
      return 'Включите Long Poll API и событие «Входящее сообщение» в настройках сообщества.'
    case 'wrong-channel':
      return 'Токен принадлежит другому каналу. Для него нажмите «Добавить канал».'
    case 'already-connected':
      return 'Канал уже подключён. Обновите страницу.'
    case 'unavailable':
      return 'Сервис недоступен. Повторите попытку позже.'
    case 'failed':
      return failureMessage(result.status)
  }
}

export function ChannelsPanel() {
  const { setSubject } = useSession()
  const queryClient = useQueryClient()
  const query = useQuery(channelQueryOptions)
  const [form, setForm] = useState<Channel | 'new' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState(false)

  const unauthorized = query.data?.kind === 'unauthorized'
  useEffect(() => {
    if (unauthorized) {
      setSubject(null) // сессия истекла — guard уведёт на вход
    }
  }, [unauthorized, setSubject])

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: channelQueryOptions.queryKey })
  }

  async function handleDisconnect(channel: Channel) {
    if (!window.confirm(`Отключить @${channel.bot_username}? Новые сообщения перестанут приходить.`)) return
    setDisconnecting(true)
    setNotice(null)
    try {
      const result = await disconnectChannel(channel.id)
      if (result.kind === 'success') {
        refresh()
      } else if (result.kind === 'unauthorized') {
        setSubject(null)
      } else {
        setNotice(message(result))
      }
    } catch {
      setNotice(failureMessage())
    }
    setDisconnecting(false)
  }

  const data = query.data
  const channels = data?.kind === 'success' ? data.value : null

  return (
    <Stack gap="lg">
      <Stack gap={4}>
        <Group gap="sm" align="baseline">
          <Title order={1}>Каналы</Title>
          {channels && (
            <Text size="sm" c="dimmed">
              работает {channels.filter((item) => item.status === 'connected').length} из {channels.length}
            </Text>
          )}
        </Group>
        <Text c="dimmed">
          Подключите мессенджеры, чтобы новые сообщения клиентов попадали во «Входящие».
        </Text>
      </Stack>

      {notice && (
        <Alert color="red" role="alert" withCloseButton onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}

      {(query.isPending || unauthorized) && <Loader aria-label="Загрузка каналов" />}
      {(query.isError || (data && !channels && !unauthorized)) && (
        <Alert color="red" title="Не удалось загрузить каналы">
          <Stack gap="xs" align="flex-start">
            <span>{data && data.kind === 'failed' ? failureMessage(data.status) : failureMessage()}</span>
            <Button size="xs" variant="default" onClick={() => void query.refetch()}>
              Повторить
            </Button>
          </Stack>
        </Alert>
      )}

      {channels && (
        <div className="logos-channels-layout">
          <Stack gap="md" style={{ minWidth: 0 }}>
            {!form && <Button style={{ alignSelf: 'flex-start' }} onClick={() => setForm('new')}>Добавить канал</Button>}
            {form && (
              <ConnectForm
                key={form === 'new' ? 'new' : form.id}
                channel={form === 'new' ? null : form}
                onCancel={() => setForm(null)}
                onConnected={() => {
                  refresh()
                  setForm(null)
                }}
              />
            )}
            <SimpleGrid cols={{ base: 1, xl: 2 }} spacing="lg">
              {channels.map((channel) => (
                <ChannelCard
                  key={channel.id}
                  channel={channel}
                  disconnecting={disconnecting}
                  onConnect={() => setForm(channel)}
                  onDisconnect={() => void handleDisconnect(channel)}
                />
              ))}
            </SimpleGrid>
          </Stack>
          <ChannelGuide />
        </div>
      )}

      <Text size="xs" c="dimmed">
        Каналами управляет только администратор. После отключения переписка остаётся.
      </Text>
    </Stack>
  )
}

/** Карточка-подсказка рядом со списком каналов: заполняет пустое место и объясняет шаги. */
function ChannelGuide() {
  const steps = [
    ['Подготовьте канал', 'В Telegram отправьте /newbot боту @BotFather. В ВК включите сообщения сообщества и Long Poll API.'],
    ['Скопируйте токен', 'Для Telegram подойдёт токен бота, для ВКонтакте — ключ доступа сообщества с правами на управление сообществом, сообщения и документы.'],
    ['Добавьте в Logos', 'Нажмите «Добавить канал», выберите сервис и вставьте токен. Logos сам проверит доступ.'],
  ]
  return (
    <Paper className="logos-info-card" bg="gray.0" p={{ base: 'md', sm: 'lg' }}>
      <Stack gap="md">
        <Stack gap={2}>
          <Title order={2} fz="lg">
            Как подключить канал
          </Title>
          <Text size="sm" c="dimmed">
            Можно подключить несколько ботов и сообществ — все диалоги соберутся в одном окне.
          </Text>
        </Stack>
        <Stack gap="sm">
          {steps.map(([title, text], index) => (
            <div className="logos-info-step" key={title}>
              <span className="logos-info-step-number" aria-hidden="true">
                {index + 1}
              </span>
              <Stack gap={2}>
                <Text size="sm" fw={600}>
                  {title}
                </Text>
                <Text size="sm" c="dimmed">
                  {text}
                </Text>
              </Stack>
            </div>
          ))}
        </Stack>
        <div className="logos-info-note">
          <Text size="sm" c="dimmed">
            Токены хранятся на сервере и не показываются после сохранения. Отключение канала не
            удаляет уже полученную переписку.
          </Text>
        </div>
      </Stack>
    </Paper>
  )
}

function ChannelCard({
  channel,
  disconnecting,
  onConnect,
  onDisconnect,
}: {
  channel: Channel
  disconnecting: boolean
  onConnect: () => void
  onDisconnect: () => void
}) {
  const isError = channel.status === 'error'
  return (
    <Paper
      p={{ base: 'md', sm: 'lg' }}
      bg={isError ? 'red.0' : 'gray.0'}
      style={isError ? { boxShadow: 'inset 3px 0 0 var(--mantine-color-red-6)' } : undefined}
    >
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap">
          <Title order={2} fz="lg">
            {channelLabel(channel.provider)}
          </Title>
          {channel.status === 'connected' && (
            <Badge color="green" variant="light">
              подключён
            </Badge>
          )}
          {isError && (
            <Badge color="red" variant="light">
              ошибка
            </Badge>
          )}
          {channel.status === 'disconnected' && (
            <Badge color="gray" variant="light">
              не подключён
            </Badge>
          )}
        </Group>

        {channel.bot_username && (
          <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            {channel.name}, @{channel.bot_username}
          </Text>
        )}
        {isError && channel.error && <Text size="sm">{ERRORS[channel.error]}</Text>}

        <Group>
          {channel.status !== 'disconnected' && (
            <Anchor component="button" size="sm" onClick={onDisconnect} disabled={disconnecting}>
              Отключить
            </Anchor>
          )}
          {isError && <Button onClick={onConnect}>Переподключить</Button>}
          {!channel.can_reconnect && <Text size="sm">Архив. Добавьте бота как новый канал.</Text>}
          {channel.status === 'disconnected' && channel.can_reconnect && (
            <Button variant="default" onClick={onConnect}>
              Подключить
            </Button>
          )}
        </Group>
      </Stack>
    </Paper>
  )
}

function ConnectForm({
  channel,
  onCancel,
  onConnected,
}: {
  channel: Channel | null
  onCancel: () => void
  onConnected: (channel: Channel) => void
}) {
  const { setSubject } = useSession()
  const [token, setToken] = useState('')
  const [name, setName] = useState(channel?.name ?? '')
  const [provider, setProvider] = useState<Channel['provider']>(channel?.provider ?? 'telegram')
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [found, setFound] = useState<string | null>(null)
  const [pending, setPending] = useState<'check' | 'connect' | null>(null)

  async function run<T>(kind: 'check' | 'connect', action: () => Promise<Result<T>>) {
    setPending(kind)
    setTokenError(null)
    setFound(null)
    try {
      const result = await action()
      setPending(null)
      if (result.kind === 'success') {
        return result.value
      }
      if (result.kind === 'unauthorized') {
        setSubject(null)
      } else {
        setTokenError(message(result))
      }
    } catch {
      setPending(null)
      setTokenError(failureMessage())
    }
    return null
  }

  async function handleCheck() {
    const username = await run('check', () => checkToken(provider, token))
    if (username) {
      setFound(username)
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const connected = await run('connect', () => connectChannel(provider, token, name, channel?.id))
    if (connected) {
      onConnected(connected)
    }
  }

  return (
    <Paper bg="gray.0" p={{ base: 'md', sm: 'lg' }}>
      <form onSubmit={handleSubmit} noValidate>
        <Stack gap="md">
          <Title order={2} fz="lg">
            Подключить {channel ? `@${channel.bot_username}` : 'канал'}
          </Title>
          {!channel && (
            <SegmentedControl
              disabled={pending !== null}
              value={provider}
              data={[{ value: 'telegram', label: 'Telegram' }, { value: 'vk', label: 'ВКонтакте' }]}
              onChange={(value) => {
                setProvider(value as Channel['provider'])
                setToken('')
                setFound(null)
                setTokenError(null)
              }}
            />
          )}
          {provider === 'vk' ? (
            <details open>
              <Text component="summary" fw={600} size="sm" style={{ cursor: 'pointer' }}>
                Как настроить сообщество ВКонтакте
              </Text>
              <Text size="sm" my="xs">
                Откройте сообщество на компьютере с правами администратора. Отдельный бот не нужен.
              </Text>
              <List type="ordered" size="sm" spacing="xs">
                <List.Item>
                  <strong>Включите сообщения.</strong> В разделе «Управление → Сообщения» включите
                  «Сообщения сообщества» и «Возможности ботов». Сохраните изменения.
                </List.Item>
                <List.Item>
                  <strong>Создайте ключ.</strong> Откройте «Управление → Дополнительно → Работа с API →
                  Ключи доступа». Нажмите «Создать ключ», разрешите управление сообществом
                  и доступ к сообщениям и документам. Подтвердите создание и скопируйте ключ.
                </List.Item>
                <List.Item>
                  <strong>Включите Long Poll API.</strong> В разделе «Работа с API» откройте вкладку
                  «Long Poll API», включите её и выберите версию 5.199. В «Типы событий → Сообщения»
                  отметьте «Входящее сообщение» и сохраните настройки.
                </List.Item>
                {import.meta.env.VITE_MOCK !== '1' && (
                  <List.Item>
                    <strong>Подключите сообщество.</strong> Вставьте ключ ниже, нажмите «Проверить
                    подключение», затем «Подключить». Отправьте со своей страницы новое сообщение
                    сообществу и проверьте «Входящие» менеджера в Logos.
                  </List.Item>
                )}
              </List>
            </details>
          ) : import.meta.env.VITE_MOCK !== '1' && (
            <List type="ordered" size="sm" c="dimmed">
              <List.Item>Создайте бота у @BotFather</List.Item>
              <List.Item>Скопируйте токен и вставьте ниже</List.Item>
              <List.Item>Logos отключит вебхук бота и пропустит накопленные сообщения.</List.Item>
            </List>
          )}
          {import.meta.env.VITE_MOCK === '1' && (
            <Alert>Демо без подключения к мессенджерам. Используйте demo-1, demo-2 и т. д. Не вводите настоящий токен.</Alert>
          )}
          <PasswordInput
            label={provider === 'vk' ? 'Ключ доступа сообщества' : 'Токен бота'}
            disabled={pending !== null}
            maxLength={512}
            required
            autoComplete="off"
            value={token}
            onChange={(event) => {
              setToken(event.currentTarget.value)
              setFound(null)
            }}
            error={tokenError}
          />
          <TextInput
            label="Как назвать в Logos"
            placeholder={found ?? channelLabel(provider)}
            maxLength={200}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Group gap="sm">
            <Button
              variant="default"
              onClick={handleCheck}
              loading={pending === 'check'}
              disabled={!token.trim() || pending !== null}
            >
              Проверить подключение
            </Button>
            {found && (
              <Text size="sm" c="green" role="status">
                ✓ Бот найден: @{found}
              </Text>
            )}
          </Group>
          <Group gap="sm">
            <Button
              type="submit"
              loading={pending === 'connect'}
              disabled={!token.trim() || pending !== null}
            >
              Подключить
            </Button>
            <Button variant="default" onClick={onCancel} disabled={pending !== null}>
              Отмена
            </Button>
          </Group>
        </Stack>
      </form>
    </Paper>
  )
}
