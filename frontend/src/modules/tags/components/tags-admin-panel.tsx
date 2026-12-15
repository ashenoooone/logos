import { Alert, Button, Flex, Group, Loader, Paper, SimpleGrid, Stack, Text, TextInput, Title } from '@mantine/core'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'

import { failureMessage, type ApiResponse } from '@/common/api-client'
import { useSession } from '@/modules/session'

import {
  adminTagsQueryOptions,
  confirmTagDelete,
  createStandardTag,
  deleteTag,
  renameTag,
  tagsQueryOptions,
  type Tag,
} from '../api/tags'
import { TagBadge } from './tag-badge'

/** Раздел администратора «Теги» (#8): стандартные теги, переименование и удаление любых тегов. */
export function TagsAdminPanel() {
  const { setSubject } = useSession()
  const queryClient = useQueryClient()
  const query = useQuery(adminTagsQueryOptions)
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const unauthorized = query.data?.status === 401
  useEffect(() => {
    if (unauthorized) {
      setSubject(null)
    }
  }, [unauthorized, setSubject])

  /** `true` — изменение сохранено. */
  async function run(action: () => Promise<ApiResponse<{ tags?: Tag[] }>>) {
    setPending(true)
    setError(null)
    let saved = false
    try {
      const response = await action()
      if (response.status === 401) {
        setSubject(null)
      } else if (response.status === 409) {
        setError('Такой тег уже есть (регистр не важен).')
      } else if (response.status === 422) {
        setError('Название тега — от 1 до 50 символов.')
      } else if (response.status !== 200) {
        setError(failureMessage(response.status))
      } else {
        queryClient.setQueryData(adminTagsQueryOptions.queryKey, response)
        void queryClient.invalidateQueries({ queryKey: tagsQueryOptions.queryKey })
        void queryClient.invalidateQueries({ queryKey: ['conversations'] })
        saved = true
      }
    } catch {
      setError(failureMessage())
    }
    setPending(false)
    return saved
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault()
    if (name.trim() && (await run(() => createStandardTag(name)))) {
      setName('')
    }
  }

  function handleRename(tag: Tag) {
    const next = window.prompt('Новое название тега', tag.name)
    if (next !== null && next.trim() && next.trim() !== tag.name) {
      void run(() => renameTag(tag.id, next))
    }
  }

  if (query.isPending || unauthorized) {
    return <Loader aria-label="Загрузка тегов" />
  }
  const tags = query.data?.status === 200 ? query.data.data.tags : undefined
  if (!tags) {
    return (
      <Alert color="red" title="Не удалось загрузить теги">
        <Button size="xs" variant="default" onClick={() => void query.refetch()}>
          Повторить
        </Button>
      </Alert>
    )
  }

  const standard = tags.filter((tag) => tag.standard).length
  const marks = tags.reduce((sum, tag) => sum + tag.conversation_count, 0)

  return (
    <Stack gap="lg">
      <Stack gap={4}>
        <Title order={1}>Теги</Title>
        <Text c="dimmed">Метки для быстрого поиска и группировки обращений.</Text>
      </Stack>
      {error && (
        <Alert color="red" role="alert" withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="lg">
        <SummaryTile tone="violet" label="Всего тегов" value={tags.length} />
        <SummaryTile tone="green" label="Стандартные" value={standard} />
        <SummaryTile tone="orange" label="На диалогах" value={marks} />
      </SimpleGrid>

      <Flex direction={{ base: 'column', md: 'row' }} gap="xl" align="flex-start">
        <Stack gap={0} style={{ flex: 1, minWidth: 0 }} w="100%">
          {tags.length === 0 && (
            <Text c="dimmed" py="md">
              Тегов пока нет.
            </Text>
          )}
          {tags.map((tag) => (
            <Group
              key={tag.id}
              className="logos-row"
              justify="space-between"
              wrap="wrap"
              gap="sm"
            >
              <Group gap="md" wrap="wrap" style={{ minWidth: 0 }}>
                <TagBadge tag={tag} />
                <Text size="sm" c="dimmed">
                  {tag.standard ? 'Стандартный' : tag.author}
                </Text>
                <Text size="sm" c="dimmed">
                  диалогов: {tag.conversation_count}
                </Text>
              </Group>
              <Group gap="xs" wrap="nowrap">
                <Button size="xs" variant="default" disabled={pending} onClick={() => handleRename(tag)}>
                  Переименовать
                </Button>
                <Button
                  size="xs"
                  variant="light"
                  color="red"
                  disabled={pending}
                  onClick={() => confirmTagDelete(tag) && void run(() => deleteTag(tag.id))}
                >
                  Удалить
                </Button>
              </Group>
            </Group>
          ))}
        </Stack>

        <Paper bg="gray.0" p="lg" w={{ base: '100%', md: 340 }} style={{ flexShrink: 0 }}>
          <form onSubmit={handleCreate}>
            <Stack gap="md">
              <Title order={2} fz="lg">
                Новый стандартный тег
              </Title>
              <TextInput
                label="Название тега"
                placeholder="Например, «Доставка»"
                maxLength={50}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
              />
              <Button type="submit" loading={pending} disabled={!name.trim()} fullWidth>
                Добавить
              </Button>
              <Text size="sm" c="dimmed">
                Стандартные теги видны всем менеджерам в подсказках. Менеджеры создают свои теги сами и
                удаляют только свои. Удалённый тег снимается со всех диалогов.
              </Text>
            </Stack>
          </form>
        </Paper>
      </Flex>
    </Stack>
  )
}

function SummaryTile({ tone, label, value }: { tone: 'violet' | 'green' | 'orange'; label: string; value: number }) {
  return (
    <div className={`logos-hub-tile logos-hub-stat logos-hub-${tone}`}>
      <Text component="span" className="logos-hub-title">
        {label}
      </Text>
      <p className="logos-hub-figure">
        <span className="logos-hub-number">{value}</span>
      </p>
    </div>
  )
}
