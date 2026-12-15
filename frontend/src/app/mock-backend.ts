// Демо-бэкенд для статической сборки (GitHub Pages): перехватывает fetch к API
// и хранит всё в localStorage. Включается только при VITE_MOCK=1; в обычную сборку
// не попадает (динамический import в main.tsx).
// ponytail: одна схема в одном JSON-ключе, без миграций — при смене формы жмите «Сбросить демо».

const KEY = 'logos-mock-db-v1'
const FILE_KEY = 'logos-mock-file-'
const BASE = import.meta.env.BASE_URL
const MINUTE = 60_000

type Id = number
type Me = { type: 'administrator' } | { type: 'manager'; id: Id; name: string; email: string }

interface ManagerRow {
  id: Id
  name: string
  email: string
  password: string | null
  on_shift: boolean
  created_at: string
}
interface MessageRow {
  id: Id
  conversation_id: Id
  direction: 'in' | 'out'
  manager_id: Id | null
  kind: 'text' | 'photo' | 'document'
  text: string | null
  file: { name: string; size: number | null; available: boolean } | null
  status: 'delivered' | 'failed' | null
  read: boolean
  created_at: string
}
interface ConversationRow {
  id: Id
  name: string
  tags: Id[]
  pins: Record<string, string>
  assignee_id: Id | null
}
interface TagRow {
  id: Id
  name: string
  author_id: Id | null
}
interface TemplateRow {
  id: Id
  name: string
  text: string
  author_id: Id
}
interface CommentRow {
  id: Id
  conversation_id: Id
  text: string
  author_id: Id
  created_at: string
  mentions: { id: Id; name: string }[]
}
interface NoteRow {
  id: Id
  conversation_id: Id
  text: string
  visibility: 'team' | 'private'
  author_id: Id
  version: number
  created_at: string
  updated_at: string
}
interface TransferRow {
  id: Id
  conversation_id: Id
  from_id: Id | null
  to_id: Id
  comment: string
  status: 'pending' | 'accepted' | 'returned'
  created_at: string
  resolved_at: string | null
}
interface Filters {
  channel: string[]
  tag: Id[]
  status: string[]
}
interface Prefs {
  sort: string
  saved_filters: { id: Id; name: string; filters: Filters }[]
}
interface AuditRow {
  id: Id
  occurred_at: string
  actor: { kind: 'administrator' | 'manager'; id: Id; name: string }
  action: 'login' | 'logout' | 'tag_deleted' | 'export'
  description: string
  ip: string
}
interface Db {
  seq: number
  me: Me | null
  managers: ManagerRow[]
  invitations: Record<string, Id>
  otp: Record<string, string>
  emailChanges: Record<string, { manager_id: Id; email: string }>
  channels: {
    id: number
    can_reconnect: boolean
    provider: 'telegram' | 'vk'
    name: string | null
    bot_username: string | null
    status: 'connected' | 'error' | 'disconnected'
    error: null
    updated_at: string | null
  }[]
  conversations: ConversationRow[]
  messages: MessageRow[]
  tags: TagRow[]
  templates: TemplateRow[]
  comments: CommentRow[]
  notes: NoteRow[]
  transfers: TransferRow[]
  prefs: Record<string, Prefs>
  audit: AuditRow[]
}

const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString()

// Те же данные, что у бэкенда в demo_seed.py: (минут назад, направление, текст, статус).
type Line = [number, 'in' | 'out', string, 'delivered' | 'failed' | null]
const MANAGERS: [string, string][] = [
  ['Анна Смирнова', 'anna@demo.logos'],
  ['Игорь Петров', 'igor@demo.logos'],
  ['Мария Козлова', 'maria@demo.logos'],
]
const TAGS: [string, Id | null][] = [
  ['VIP', null],
  ['Оплата', null],
  ['Доставка', null],
  ['Возврат', null],
  ['Новый клиент', null],
  ['Перезвонить', 1],
]
const DIALOGS: [string, string[], Line[], boolean][] = [
  [
    'Екатерина Волкова',
    ['Новый клиент'],
    [
      [60 * 24 * 400 + 60, 'in', 'Добрый день! Есть ли рассрочка на диваны?', null],
      [60 * 24 * 400 + 10, 'out', 'Да, на 6 месяцев без переплаты.', 'delivered'],
      [60 * 24 * 12 + 30, 'in', 'Здравствуйте! Интересует доставка дивана «Осло».', null],
      [60 * 24 * 12, 'out', 'Доставим в Казань за 7 дней.', 'delivered'],
      [12, 'in', 'Здравствуйте! Подскажите, есть ли диван «Осло» в сером цвете?', null],
      [9, 'in', 'И сколько займёт доставка в Казань?', null],
    ],
    false,
  ],
  [
    'Дмитрий Орлов',
    ['VIP', 'Оплата'],
    [
      [180, 'in', 'Добрый день, выставите, пожалуйста, счёт на юрлицо.', null],
      [172, 'out', 'Добрый день, Дмитрий! Пришлите реквизиты компании.', 'delivered'],
      [165, 'in', 'Реквизиты во вложении.', null],
      [150, 'out', 'Спасибо, счёт отправим в течение часа.', 'delivered'],
      [35, 'in', 'Оплатили, проверьте, пожалуйста.', null],
    ],
    false,
  ],
  [
    'Ольга Невская',
    ['Доставка'],
    [
      [60 * 26, 'in', 'Когда приедет мой заказ №10482?', null],
      [60 * 25, 'out', 'Ольга, заказ у курьера, привезём завтра 10–14.', 'delivered'],
      [60 * 25 - 5, 'in', 'Отлично, спасибо!', null],
    ],
    true,
  ],
  [
    'Сергей Кузнецов',
    ['Возврат'],
    [
      [60 * 5, 'in', 'Пришёл стул с царапиной на спинке. Хочу вернуть.', null],
      [60 * 5 - 10, 'out', 'Сергей, извините! Пришлите фото повреждения.', 'delivered'],
      [60 * 4, 'in', 'Фото не могу сделать сейчас, вечером пришлю.', null],
      [60 * 4 - 3, 'out', 'Хорошо, оформим возврат сразу после фото.', 'failed'],
    ],
    true,
  ],
  [
    '@alex_design',
    ['VIP', 'Перезвонить'],
    [
      [60 * 50, 'in', 'Нужна консультация по комплектации офиса на 20 мест.', null],
      [60 * 49, 'out', 'Александр, удобно созвониться завтра в 11:00?', 'delivered'],
      [60 * 48, 'in', 'Да, давайте.', null],
    ],
    true,
  ],
  [
    'Наталья Белова',
    [],
    [
      [60 * 24 * 3, 'in', 'Работаете в выходные?', null],
      [60 * 24 * 3 - 20, 'out', 'Да, по субботам с 10 до 18.', 'delivered'],
    ],
    true,
  ],
  ['Павел Морозов', ['Новый клиент', 'Оплата'], [[3, 'in', 'Можно оплатить частями?', null]], false],
]

function seed(): Db {
  const db: Db = {
    seq: 100,
    me: null,
    managers: MANAGERS.map(([name, email], index) => ({
      id: index + 1,
      name,
      email,
      password: 'demo1234',
      on_shift: true,
      created_at: ago(60 * 24 * 30),
    })),
    invitations: {},
    otp: {},
    emailChanges: {},
    channels: [{
      id: 1,
      can_reconnect: true,
      provider: 'telegram',
      name: 'Telegram',
      bot_username: 'demo_telegram_1',
      status: 'connected',
      error: null,
      updated_at: ago(60 * 24 * 30),
    }],
    conversations: [],
    messages: [],
    tags: TAGS.map(([name, author_id], index) => ({ id: index + 1, name, author_id })),
    templates: [
      { id: 1, name: 'Приветствие', text: 'Здравствуйте, {клиент}! Чем можем помочь?', author_id: 1 },
      { id: 2, name: 'Статус заказа', text: 'Заказ №{номер} привезём {дата}.', author_id: 2 },
    ],
    comments: [],
    notes: [],
    transfers: [],
    prefs: {},
    audit: [],
  }
  DIALOGS.forEach(([name, tags, lines, read], index) => {
    const conversation_id = index + 1
    db.conversations.push({
      id: conversation_id,
      name,
      tags: tags.map((tag) => db.tags.find((row) => row.name === tag)!.id),
      pins: {},
      assignee_id: null,
    })
    for (const [minutes, direction, text, status] of lines) {
      const isDocument = text === 'Реквизиты во вложении.'
      db.messages.push({
        id: ++db.seq,
        conversation_id,
        direction,
        manager_id: direction === 'out' ? (index % 3) + 1 : null,
        kind: isDocument ? 'document' : 'text',
        text,
        file: isDocument ? { name: 'Реквизиты.txt', size: 120, available: false } : null,
        status,
        read: direction === 'out' || read,
        created_at: ago(minutes),
      })
    }
  })
  db.comments.push({
    id: ++db.seq,
    conversation_id: 2,
    text: '@Игорь Петров проверь оплату, пожалуйста',
    author_id: 1,
    created_at: ago(30),
    mentions: [{ id: 2, name: 'Игорь Петров' }],
  })
  db.notes.push({
    id: ++db.seq,
    conversation_id: 2,
    text: 'Постоянный клиент, работает по счёту с отсрочкой 5 дней.',
    visibility: 'team',
    author_id: 2,
    version: 1,
    created_at: ago(60 * 24 * 5),
    updated_at: ago(60 * 24 * 5),
  })
  const actors: AuditRow['actor'][] = [
    { kind: 'administrator', id: 1, name: 'Администратор' },
    ...db.managers.map((row) => ({ kind: 'manager' as const, id: row.id, name: row.name })),
  ]
  for (let day = 6; day >= 0; day--) {
    for (const actor of actors) {
      audit(db, actor, 'login', 'Вход в систему', ago(60 * 24 * day + 60 * 9 + actor.id * 7))
    }
  }
  return db
}

function load(): Db {
  const raw = localStorage.getItem(KEY)
  if (raw) {
    try {
      const db = JSON.parse(raw) as Db
      db.channels ??= seed().channels
      return db
    } catch {
      // битые данные — пересоздаём
    }
  }
  const db = seed()
  save(db)
  return db
}

function save(db: Db) {
  localStorage.setItem(KEY, JSON.stringify(db))
}

function audit(db: Db, actor: AuditRow['actor'], action: AuditRow['action'], description: string, at = ago(0)) {
  db.audit.push({ id: ++db.seq, occurred_at: at, actor, action, description, ip: '127.0.0.1' })
}

function actorOf(db: Db): AuditRow['actor'] | null {
  if (!db.me) return null
  if (db.me.type === 'administrator') return { kind: 'administrator', id: 1, name: 'Администратор' }
  return { kind: 'manager', id: db.me.id, name: db.me.name }
}

// --- ответы ---------------------------------------------------------------------------

type Reply = [number, unknown?]
type Ctx = { db: Db; body: Record<string, unknown>; raw: unknown; params: string[]; query: URLSearchParams }
type Handler = (ctx: Ctx) => Reply | Promise<Reply>
type Guard = 'any' | 'manager' | 'admin' | 'user'

const routes: [string, RegExp, Guard, Handler][] = []
function route(method: string, path: string, guard: Guard, handler: Handler) {
  routes.push([method, new RegExp(`^${path.replace(/:id/g, '(\\d+)')}$`), guard, handler])
}

const fieldError = (field: string, detail = 'Invalid value'): Reply => [422, { detail, field }]
const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const managerName = (db: Db, id: Id | null) => db.managers.find((row) => row.id === id)?.name ?? null
const meId = (db: Db) => (db.me?.type === 'manager' ? db.me.id : 0)
const isEmail = (value: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
const token = () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
const activeManagers = (db: Db) => db.managers.filter((row) => row.password)

function subjectOf(row: ManagerRow): Me {
  return { type: 'manager', id: row.id, name: row.name, email: row.email }
}

function managerView(row: ManagerRow) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: 'manager',
    status: row.password ? 'active' : 'pending',
    created_at: row.created_at,
  }
}

function passwordError(password: string, confirmation: string, field: string): Reply | null {
  if (password.length < 8) return fieldError(field, 'password must contain at least 8 characters')
  if (!/\p{L}/u.test(password)) return fieldError(field, 'password must contain a letter')
  if (!/\d/.test(password)) return fieldError(field, 'password must contain a decimal digit')
  if (password !== confirmation) return fieldError(field, 'passwords do not match')
  return null
}

// Сессия и вход
route('GET', '/auth/csrf', 'any', () => [200, { csrf_token: 'mock' }])
route('GET', '/auth/me', 'any', ({ db }) => (db.me ? [200, { subject: db.me }] : [401, { detail: 'Unauthorized' }]))
route('POST', '/auth/admin/login', 'any', ({ db, body }) => {
  if (body.login !== 'admin' || body.password !== 'admin') {
    return [401, { detail: 'Invalid credentials', attempts_remaining: 4 }]
  }
  db.me = { type: 'administrator' }
  audit(db, actorOf(db)!, 'login', 'Вход в систему')
  return [200, { subject: db.me }]
})
route('POST', '/auth/manager/otp/request', 'any', ({ db, body }) => {
  const email = str(body.email).toLowerCase()
  if (!isEmail(email)) return fieldError('email', 'Invalid email address')
  const code = String(Math.floor(100_000 + Math.random() * 900_000))
  db.otp[email] = code
  notify(`Письмо на ${email}: код входа ${code}`)
  return [202, { detail: 'If the account exists, a sign-in code will be sent' }]
})
route('POST', '/auth/manager/otp/verify', 'any', ({ db, body }) => {
  const email = str(body.email).toLowerCase()
  const manager = activeManagers(db).find((row) => row.email.toLowerCase() === email)
  if (!manager || !db.otp[email] || db.otp[email] !== body.code) {
    return [401, { detail: 'Invalid or expired sign-in code' }]
  }
  delete db.otp[email]
  db.me = subjectOf(manager)
  audit(db, actorOf(db)!, 'login', 'Вход в систему')
  return [200, { subject: db.me }]
})
route('POST', '/auth/logout', 'any', ({ db }) => {
  const actor = actorOf(db)
  if (actor) audit(db, actor, 'logout', 'Выход из системы')
  db.me = null
  return [204]
})

// Менеджеры и приглашения
function invite(db: Db, manager: ManagerRow) {
  for (const [key, id] of Object.entries(db.invitations)) {
    if (id === manager.id) delete db.invitations[key]
  }
  const value = token()
  db.invitations[value] = manager.id
  notify(`Приглашение для ${manager.email}`, `${BASE}invitation#token=${value}`)
}
route('GET', '/admin/managers', 'admin', ({ db }) => [200, { managers: db.managers.map(managerView) }])
route('POST', '/admin/managers', 'admin', ({ db, body }) => {
  const name = str(body.name)
  const email = str(body.email).toLowerCase()
  if (!name) return fieldError('name', 'Name must not be blank')
  if (!isEmail(email)) return fieldError('email', 'Invalid email address')
  if (db.managers.some((row) => row.email.toLowerCase() === email)) {
    return fieldError('email', 'A manager with this email already exists')
  }
  const manager: ManagerRow = { id: ++db.seq, name, email, password: null, on_shift: true, created_at: ago(0) }
  db.managers.push(manager)
  invite(db, manager)
  return [201, { manager: managerView(manager) }]
})
route('POST', '/admin/managers/:id/invitation', 'admin', ({ db, body, params }) => {
  const manager = db.managers.find((row) => row.id === Number(params[0]))
  if (!manager) return [404, { detail: 'Not Found' }]
  if (manager.password) return [409, { detail: 'Invitation already accepted' }]
  const email = str(body.email).toLowerCase()
  if (email) {
    if (!isEmail(email)) return fieldError('email', 'Invalid email address')
    if (db.managers.some((row) => row.id !== manager.id && row.email.toLowerCase() === email)) {
      return fieldError('email', 'A manager with this email already exists')
    }
    manager.email = email
  }
  invite(db, manager)
  return [200, { manager: managerView(manager) }]
})
route('POST', '/invitations/preview', 'any', ({ db, body }) => {
  const manager = db.managers.find((row) => row.id === db.invitations[str(body.token)])
  if (!manager) return [410, { detail: 'Invitation is no longer valid' }]
  return [200, { name: manager.name, email: manager.email, expires_at: ago(-60 * 24) }]
})
route('POST', '/invitations/accept', 'any', ({ db, body }) => {
  const key = str(body.token)
  const manager = db.managers.find((row) => row.id === db.invitations[key])
  if (!manager) return [410, { detail: 'Invitation is no longer valid' }]
  const password = String(body.password ?? '')
  const error = passwordError(password, String(body.password_confirmation ?? ''), 'password')
  if (error) return error
  manager.password = password
  delete db.invitations[key]
  db.me = subjectOf(manager)
  return [200, { subject: db.me }]
})

// Профиль менеджера
route('POST', '/account/name', 'manager', ({ db, body }) => {
  const name = str(body.name)
  if (!name) return fieldError('name', 'Name must not be blank')
  const manager = db.managers.find((row) => row.id === meId(db))!
  manager.name = name
  db.me = subjectOf(manager)
  return [200, { subject: db.me }]
})
route('POST', '/account/email', 'manager', ({ db, body }) => {
  const email = str(body.email).toLowerCase()
  const manager = db.managers.find((row) => row.id === meId(db))!
  if (!isEmail(email)) return fieldError('email', 'Invalid email address')
  if (email === manager.email.toLowerCase()) return fieldError('email', 'Email is unchanged')
  if (db.managers.some((row) => row.email.toLowerCase() === email)) {
    return fieldError('email', 'Email is already taken')
  }
  const value = token()
  db.emailChanges[value] = { manager_id: manager.id, email }
  notify(`Письмо на ${email}: подтверждение адреса`, `${BASE}email-confirmation#token=${value}`)
  return [202, { pending_email: email }]
})
route('POST', '/account/email/confirm', 'any', ({ db, body }) => {
  const key = str(body.token)
  const change = db.emailChanges[key]
  const manager = change && db.managers.find((row) => row.id === change.manager_id)
  if (!change || !manager) return [410, { detail: 'Link is no longer valid' }]
  delete db.emailChanges[key]
  if (db.managers.some((row) => row.email.toLowerCase() === change.email)) return [409, { detail: 'Email is already taken' }]
  manager.email = change.email
  if (db.me?.type === 'manager' && db.me.id === manager.id) db.me = subjectOf(manager)
  return [200, { manager_id: manager.id, email: manager.email }]
})
route('POST', '/account/password', 'manager', ({ db, body }) => {
  const manager = db.managers.find((row) => row.id === meId(db))!
  const current = String(body.current_password ?? '')
  if (!current) return fieldError('current_password', 'Current password is required')
  if (current !== manager.password) return fieldError('current_password', 'Invalid current password')
  const next = String(body.new_password ?? '')
  const confirmation = String(body.new_password_confirmation ?? '')
  const error = passwordError(next, next, 'new_password')
  if (error) return error
  if (next !== confirmation) return fieldError('new_password_confirmation', 'passwords do not match')
  manager.password = next
  return [200, {}]
})

// Каналы
route('GET', '/admin/channels', 'admin', ({ db }) => [200, { channels: db.channels }])
for (const provider of ['telegram', 'vk'] as const) {
  function demoBot(value: unknown) {
    const match = /^demo-(\d{1,9})$/.exec(str(value))
    return match ? `demo_${provider}_${match[1]}` : null
  }
  route('POST', `/admin/channels/${provider}/check`, 'admin', ({ body }) => {
    const username = demoBot(body.token)
    return username ? [200, { bot_username: username }] : fieldError('token', 'Invalid bot token')
  })
  route('POST', `/admin/channels/${provider}`, 'admin', ({ db, body }) => {
    const username = demoBot(body.token)
    if (!username) return fieldError('token', 'Invalid bot token')
    const existing = db.channels.find((item) => item.bot_username === username)
    if (body.channel_id && existing?.id !== body.channel_id) return fieldError('channel_id')
    if (existing?.status === 'connected') return [409, { detail: 'Channel already connected' }]
    const channel = {
      id: existing?.id ?? ++db.seq, provider, can_reconnect: true,
      name: str(body.name) || username, bot_username: username,
      status: 'connected' as const, error: null, updated_at: ago(0),
    }
    if (existing) Object.assign(existing, channel)
    else db.channels.push(channel)
    return [200, { channel }]
  })
}
route('POST', '/admin/channels/:id/disconnect', 'admin', ({ db, params }) => {
  const channel = db.channels.find((item) => item.id === Number(params[0]))
  if (!channel) return notFound
  channel.status = 'disconnected'
  channel.updated_at = ago(0)
  return [200, { channel }]
})

// Входящие
function messageView(db: Db, row: MessageRow) {
  return {
    id: row.id,
    direction: row.direction,
    author: row.direction === 'out' ? managerName(db, row.manager_id) : null,
    kind: row.kind,
    text: row.text,
    file: row.file,
    status: row.status,
    created_at: row.created_at,
  }
}
const messagesOf = (db: Db, id: Id) => db.messages.filter((row) => row.conversation_id === id)
const tagRefs = (db: Db, ids: Id[]) =>
  db.tags.filter((tag) => ids.includes(tag.id)).map((tag) => ({ id: tag.id, name: tag.name }))
const findConversation = (db: Db, id: string) => db.conversations.find((row) => row.id === Number(id))
const notFound: Reply = [404, { detail: 'Not Found' }]

route('GET', '/conversations', 'manager', ({ db, query }) => {
  const q = (query.get('q') ?? '').trim().toLowerCase()
  const incoming = db.messages.filter((row) => row.direction === 'in')
  const conversations = db.conversations
    .map((conversation) => {
      const messages = messagesOf(db, conversation.id)
      return { conversation, messages, last: messages.at(-1) }
    })
    .filter(
      ({ conversation, messages }) =>
        !q ||
        conversation.name.toLowerCase().includes(q) ||
        messages.some((row) => row.text?.toLowerCase().includes(q)),
    )
    .map(({ conversation, messages, last }) => ({
      id: conversation.id,
      provider: 'telegram',
      channel: 'telegram', channel_id: 1, channel_name: db.channels[0].name, channel_status: db.channels[0].status,
      name: conversation.name,
      last_message_at: last?.created_at ?? ago(0),
      unread_count: messages.filter((row) => row.direction === 'in' && !row.read).length,
      last_message: last ? messageView(db, last) : null,
      tags: tagRefs(db, conversation.tags),
      pinned_at: conversation.pins[meId(db)] ?? null,
    }))
    .sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at))
  return [
    200,
    {
      conversations, channels: db.channels,
      unread_total: incoming.filter((row) => !row.read).length,
      last_incoming_id: incoming.at(-1)?.id ?? null,
      incoming_total: incoming.length,
    },
  ]
})

function transferView(db: Db, row: TransferRow) {
  const ref = (id: Id | null) => (id === null ? null : { id, name: managerName(db, id) ?? '—' })
  return {
    id: row.id,
    from: ref(row.from_id),
    to: ref(row.to_id),
    comment: row.comment,
    status: row.status,
    created_at: row.created_at,
    resolved_at: row.resolved_at,
  }
}

route('GET', '/conversations/:id/messages', 'manager', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  const transfers = db.transfers.filter((row) => row.conversation_id === conversation.id)
  const assignee = conversation.assignee_id
  return [
    200,
    {
      conversation: {
        id: conversation.id,
        provider: 'telegram',
        channel: 'telegram', channel_id: 1, channel_name: db.channels[0].name, channel_status: db.channels[0].status,
        name: conversation.name,
        tags: tagRefs(db, conversation.tags),
        assignee: assignee ? { id: assignee, name: managerName(db, assignee) } : null,
        transfer: transfers.length ? transferView(db, transfers.at(-1)!) : null,
      },
      messages: messagesOf(db, conversation.id).map((row) => messageView(db, row)),
      transfers: transfers.map((row) => transferView(db, row)),
    },
  ]
})

route('GET', '/conversations/:id/client-history', 'manager', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  const key = conversation.name.toLowerCase()
  const ids = db.conversations.filter((row) => row.name.toLowerCase() === key).map((row) => row.id)
  const messages = db.messages
    .filter((row) => ids.includes(row.conversation_id))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  // Обращение — всплеск переписки; пауза > 24 ч начинает новое. Текущее не показываем.
  const bursts: MessageRow[][] = []
  for (const row of messages) {
    const last = bursts.at(-1)?.at(-1)
    if (!last || Date.parse(row.created_at) - Date.parse(last.created_at) > 24 * 60 * MINUTE) bursts.push([row])
    else bursts.at(-1)!.push(row)
  }
  const current = bursts.at(-1)
  if (current && Date.now() - Date.parse(current.at(-1)!.created_at) <= 24 * 60 * MINUTE) bursts.pop()
  const appeals = bursts.reverse().map((burst) => ({
    id: `${burst[0].conversation_id}-${burst[0].id}`,
    conversation_id: burst[0].conversation_id,
    channel: 'telegram',
    topic: (burst.find((row) => row.direction === 'in')?.text ?? '—').slice(0, 80),
    status: 'closed',
    started_at: burst[0].created_at,
    ended_at: burst.at(-1)!.created_at,
  }))
  return [200, { client: { name: conversation.name }, appeals }]
})

route('POST', '/conversations/:id/read', 'manager', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  messagesOf(db, conversation.id).forEach((row) => (row.read = true))
  return [200, { status: 'ok' }]
})
route('POST', '/conversations/:id/pin', 'manager', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  const me = meId(db)
  if (!conversation.pins[me]) {
    if (db.conversations.filter((row) => row.pins[me]).length >= 5) {
      return [409, { detail: 'Pin limit reached', limit: 5 }]
    }
    conversation.pins[me] = ago(0)
  }
  return [200, { pinned_at: conversation.pins[me] }]
})
route('DELETE', '/conversations/:id/pin', 'manager', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  if (conversation) delete conversation.pins[meId(db)]
  return [200, { status: 'ok' }]
})

// Клиент «отвечает» через несколько секунд — чтобы в демо оживали счётчик и звук.
const CLIENT_REPLIES = ['Спасибо!', 'Понял, жду.', 'Отлично, договорились.', 'А можно чуть подробнее?']
function clientReplyLater(conversationId: Id) {
  window.setTimeout(() => {
    const db = load()
    if (!db.conversations.some((row) => row.id === conversationId)) return
    db.messages.push({
      id: ++db.seq,
      conversation_id: conversationId,
      direction: 'in',
      manager_id: null,
      kind: 'text',
      text: CLIENT_REPLIES[db.seq % CLIENT_REPLIES.length],
      file: null,
      status: null,
      read: false,
      created_at: ago(0),
    })
    save(db)
  }, 6_000)
}

function outgoing(db: Db, conversationId: Id, fields: Partial<MessageRow>): MessageRow {
  const row: MessageRow = {
    id: ++db.seq,
    conversation_id: conversationId,
    direction: 'out',
    manager_id: meId(db),
    kind: 'text',
    text: null,
    file: null,
    status: 'delivered',
    read: true,
    created_at: ago(0),
    ...fields,
  }
  db.messages.push(row)
  messagesOf(db, conversationId).forEach((message) => (message.read = true))
  clientReplyLater(conversationId)
  return row
}

route('POST', '/conversations/:id/messages', 'manager', ({ db, body, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  const text = str(body.text)
  if (!text || text.length > 4096) return fieldError('text', 'Text must be 1-4096 characters')
  return [200, { message: messageView(db, outgoing(db, conversation.id, { text })) }]
})

const readDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

route('POST', '/conversations/:id/files', 'manager', async ({ db, raw, params, query }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  if (!(raw instanceof Blob) || raw.size === 0) return fieldError('file', 'File must not be empty')
  const name = query.get('name') ?? 'file'
  const text = (query.get('text') ?? '').trim()
  const row = outgoing(db, conversation.id, {
    kind: raw.type.startsWith('image/') ? 'photo' : 'document',
    text: text || null,
    file: { name, size: raw.size, available: true },
  })
  try {
    localStorage.setItem(FILE_KEY + row.id, await readDataUrl(raw))
  } catch {
    row.file!.available = false // не влез в квоту localStorage
  }
  return [200, { message: messageView(db, row) }]
})
route('POST', '/messages/:id/retry', 'manager', ({ db, params }) => {
  const row = db.messages.find((message) => message.id === Number(params[0]))
  if (!row) return notFound
  if (row.status !== 'failed') return [409, { detail: 'Message is not failed' }]
  row.status = 'delivered'
  return [200, { message: messageView(db, row) }]
})

// Внутренние комментарии
function commentView(db: Db, row: CommentRow) {
  return {
    id: row.id,
    text: row.text,
    author: managerName(db, row.author_id),
    created_at: row.created_at,
    mentions: row.mentions.map((mention) => ({
      ...mention,
      available: db.managers.some((manager) => manager.id === mention.id),
    })),
  }
}
route('GET', '/conversations/:id/comments', 'manager', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  return [
    200,
    {
      comments: db.comments
        .filter((row) => row.conversation_id === conversation.id)
        .map((row) => commentView(db, row)),
      colleagues: activeManagers(db)
        .filter((row) => row.id !== meId(db))
        .map((row) => ({ id: row.id, name: row.name })),
    },
  ]
})
route('POST', '/conversations/:id/comments', 'manager', ({ db, body, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  const text = str(body.text)
  if (!text || text.length > 4096) return fieldError('text', 'Text must be 1-4096 characters')
  const row: CommentRow = {
    id: ++db.seq,
    conversation_id: conversation.id,
    text,
    author_id: meId(db),
    created_at: ago(0),
    mentions: activeManagers(db)
      .filter((manager) => text.includes(`@${manager.name}`))
      .map((manager) => ({ id: manager.id, name: manager.name })),
  }
  db.comments.push(row)
  return [200, { comment: commentView(db, row) }]
})

// Передача обращений
route('GET', '/managers', 'manager', ({ db }) => [
  200,
  {
    managers: activeManagers(db)
      .filter((row) => row.id !== meId(db))
      .map((row) => ({ id: row.id, name: row.name, on_shift: row.on_shift })),
  },
])
const pendingTransfer = (db: Db, conversationId: Id) =>
  db.transfers.find((row) => row.conversation_id === conversationId && row.status === 'pending')
route('POST', '/conversations/:id/transfer', 'manager', ({ db, body, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  const comment = str(body.comment)
  if (!comment || comment.length > 1000) return fieldError('comment', 'Comment is required')
  const to = activeManagers(db).find((row) => row.id === body.to_manager_id)
  if (!to || !to.on_shift || to.id === meId(db) || to.id === conversation.assignee_id) {
    return fieldError('to_manager_id', 'Manager is not available')
  }
  if (pendingTransfer(db, conversation.id)) return [409, { detail: 'Transfer is pending' }]
  db.transfers.push({
    id: ++db.seq,
    conversation_id: conversation.id,
    from_id: conversation.assignee_id ?? meId(db),
    to_id: to.id,
    comment,
    status: 'pending',
    created_at: ago(0),
    resolved_at: null,
  })
  conversation.assignee_id = to.id
  return [200, { status: 'ok' }]
})
function resolveTransfer(db: Db, id: string, status: 'accepted' | 'returned'): Reply {
  const conversation = findConversation(db, id)
  if (!conversation) return notFound
  const transfer = pendingTransfer(db, conversation.id)
  if (!transfer) return [409, { detail: 'No pending transfer' }]
  if (transfer.to_id !== meId(db)) return [403, { detail: 'Forbidden' }]
  transfer.status = status
  transfer.resolved_at = ago(0)
  if (status === 'returned') conversation.assignee_id = transfer.from_id
  return [200, { status: 'ok' }]
}
route('POST', '/conversations/:id/transfer/accept', 'manager', ({ db, params }) =>
  resolveTransfer(db, params[0], 'accepted'),
)
route('POST', '/conversations/:id/transfer/return', 'manager', ({ db, params }) =>
  resolveTransfer(db, params[0], 'returned'),
)

// Сортировка и сохранённые фильтры
function prefsOf(db: Db): Prefs {
  return (db.prefs[meId(db)] ??= { sort: 'newest', saved_filters: [] })
}
route('GET', '/conversations/preferences', 'manager', ({ db }) => [200, prefsOf(db)])
route('PUT', '/conversations/preferences/sort', 'manager', ({ db, body }) => {
  if (!['newest', 'oldest', 'unread'].includes(String(body.sort))) return fieldError('sort')
  prefsOf(db).sort = String(body.sort)
  return [200, prefsOf(db)]
})
route('POST', '/conversations/saved-filters', 'manager', ({ db, body }) => {
  const name = str(body.name)
  if (!name || name.length > 50) return fieldError('name')
  const prefs = prefsOf(db)
  const filters = body.filters as Filters
  const existing = prefs.saved_filters.find((row) => row.name === name)
  if (existing) existing.filters = filters
  else prefs.saved_filters.push({ id: ++db.seq, name, filters })
  return [200, prefs]
})
route('DELETE', '/conversations/saved-filters/:id', 'manager', ({ db, params }) => {
  const prefs = prefsOf(db)
  prefs.saved_filters = prefs.saved_filters.filter((row) => row.id !== Number(params[0]))
  return [200, prefs]
})

// Теги
function tagView(db: Db, row: TagRow) {
  return {
    id: row.id,
    name: row.name,
    standard: row.author_id === null,
    own: row.author_id !== null && row.author_id === meId(db),
    author: managerName(db, row.author_id),
    conversation_count: db.conversations.filter((conversation) => conversation.tags.includes(row.id)).length,
  }
}
const visibleTags = (db: Db) =>
  db.tags.filter((row) => db.me?.type === 'administrator' || row.author_id === null || row.author_id === meId(db))
const tagList = (db: Db): Reply => [200, { tags: visibleTags(db).map((row) => tagView(db, row)) }]
const tagNameError = (db: Db, name: string, exceptId?: Id): Reply | null => {
  if (!name || name.length > 50) return fieldError('name', 'Tag name must be 1-50 characters')
  if (db.tags.some((row) => row.id !== exceptId && row.name.toLowerCase() === name.toLowerCase())) {
    return [409, { detail: 'Tag name is taken' }]
  }
  return null
}
function dropTag(db: Db, row: TagRow) {
  db.tags = db.tags.filter((tag) => tag.id !== row.id)
  db.conversations.forEach((conversation) => (conversation.tags = conversation.tags.filter((id) => id !== row.id)))
  audit(db, actorOf(db)!, 'tag_deleted', `Удалён тег «${row.name}»`)
}

route('GET', '/tags', 'manager', ({ db }) => tagList(db))
route('POST', '/conversations/:id/tags', 'manager', ({ db, body, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  let tagId: Id
  if (typeof body.tag_id === 'number') {
    const tag = db.tags.find((row) => row.id === body.tag_id)
    if (!tag) return notFound
    if (!visibleTags(db).includes(tag)) return [403, { detail: 'Forbidden' }]
    tagId = tag.id
  } else {
    const name = str(body.name)
    const error = tagNameError(db, name)
    if (error) return error
    tagId = ++db.seq
    db.tags.push({ id: tagId, name, author_id: meId(db) })
  }
  if (!conversation.tags.includes(tagId)) conversation.tags.push(tagId)
  return [200, { tags: tagRefs(db, conversation.tags) }]
})
route('DELETE', '/conversations/:id/tags/:id', 'manager', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  conversation.tags = conversation.tags.filter((id) => id !== Number(params[1]))
  return [200, { tags: tagRefs(db, conversation.tags) }]
})
route('DELETE', '/tags/:id', 'manager', ({ db, params }) => {
  const tag = db.tags.find((row) => row.id === Number(params[0]))
  if (!tag) return notFound
  if (tag.author_id !== meId(db)) return [403, { detail: 'Forbidden' }]
  dropTag(db, tag)
  return [200, { status: 'ok' }]
})
route('GET', '/admin/tags', 'admin', ({ db }) => tagList(db))
route('POST', '/admin/tags', 'admin', ({ db, body }) => {
  const name = str(body.name)
  const error = tagNameError(db, name)
  if (error) return error
  db.tags.push({ id: ++db.seq, name, author_id: null })
  return tagList(db)
})
route('PATCH', '/admin/tags/:id', 'admin', ({ db, body, params }) => {
  const tag = db.tags.find((row) => row.id === Number(params[0]))
  if (!tag) return notFound
  const name = str(body.name)
  const error = tagNameError(db, name, tag.id)
  if (error) return error
  tag.name = name
  return tagList(db)
})
route('DELETE', '/admin/tags/:id', 'admin', ({ db, params }) => {
  const tag = db.tags.find((row) => row.id === Number(params[0]))
  if (!tag) return notFound
  dropTag(db, tag)
  return tagList(db)
})

// Шаблоны ответов
const templateList = (db: Db): Reply => [
  200,
  {
    templates: [...db.templates]
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
      .map((row) => ({
        id: row.id,
        name: row.name,
        text: row.text,
        own: row.author_id === meId(db),
        author: managerName(db, row.author_id),
      })),
  },
]
const templateError = (body: Record<string, unknown>): Reply | null => {
  const name = str(body.name)
  const text = str(body.text)
  if (!name || name.length > 100) return fieldError('name')
  if (!text || text.length > 4096) return fieldError('text')
  return null
}
route('GET', '/templates', 'manager', ({ db }) => templateList(db))
route('POST', '/templates', 'manager', ({ db, body }) => {
  const error = templateError(body)
  if (error) return error
  db.templates.push({ id: ++db.seq, name: str(body.name), text: str(body.text), author_id: meId(db) })
  return templateList(db)
})
route('PATCH', '/templates/:id', 'manager', ({ db, body, params }) => {
  const template = db.templates.find((row) => row.id === Number(params[0]))
  if (!template) return notFound
  if (template.author_id !== meId(db)) return [403, { detail: 'Forbidden' }]
  const error = templateError(body)
  if (error) return error
  template.name = str(body.name)
  template.text = str(body.text)
  return templateList(db)
})
route('DELETE', '/templates/:id', 'manager', ({ db, params }) => {
  const template = db.templates.find((row) => row.id === Number(params[0]))
  if (!template) return notFound
  if (template.author_id !== meId(db)) return [403, { detail: 'Forbidden' }]
  db.templates = db.templates.filter((row) => row !== template)
  return templateList(db)
})

// Заметки о клиенте
function noteView(db: Db, row: NoteRow) {
  const own = row.author_id === meId(db)
  return {
    id: row.id,
    text: row.text,
    visibility: row.visibility,
    author: managerName(db, row.author_id),
    own,
    editable: own || db.me?.type === 'administrator',
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}
const noteList = (db: Db, conversationId: Id, status = 200): Reply => [
  status,
  {
    notes: db.notes
      .filter(
        (row) =>
          row.conversation_id === conversationId &&
          (row.visibility === 'team' || row.author_id === meId(db) || db.me?.type === 'administrator'),
      )
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)
      .map((row) => noteView(db, row)),
  },
]
const visibility = (value: unknown): NoteRow['visibility'] => (value === 'private' ? 'private' : 'team')
route('GET', '/conversations/:id/notes', 'user', ({ db, params }) => {
  const conversation = findConversation(db, params[0])
  return conversation ? noteList(db, conversation.id) : notFound
})
route('POST', '/conversations/:id/notes', 'manager', ({ db, body, params }) => {
  const conversation = findConversation(db, params[0])
  if (!conversation) return notFound
  const text = str(body.text)
  if (!text || text.length > 2000) return fieldError('text')
  db.notes.push({
    id: ++db.seq,
    conversation_id: conversation.id,
    text,
    visibility: visibility(body.visibility),
    author_id: meId(db),
    version: 1,
    created_at: ago(0),
    updated_at: ago(0),
  })
  return noteList(db, conversation.id, 201)
})
function editableNote(db: Db, params: string[]): NoteRow | Reply {
  const note = db.notes.find((row) => row.id === Number(params[1]) && row.conversation_id === Number(params[0]))
  if (!note) return notFound
  if (note.author_id !== meId(db) && db.me?.type !== 'administrator') return [403, { detail: 'Forbidden' }]
  return note
}
route('PUT', '/conversations/:id/notes/:id', 'user', ({ db, body, params }) => {
  const note = editableNote(db, params)
  if (Array.isArray(note)) return note
  const text = str(body.text)
  if (!text || text.length > 2000) return fieldError('text')
  if (body.version !== note.version) return [409, { detail: 'Note was changed', note: noteView(db, note) }]
  Object.assign(note, { text, visibility: visibility(body.visibility), version: note.version + 1, updated_at: ago(0) })
  return noteList(db, note.conversation_id)
})
route('DELETE', '/conversations/:id/notes/:id', 'user', ({ db, params }) => {
  const note = editableNote(db, params)
  if (Array.isArray(note)) return note
  db.notes = db.notes.filter((row) => row !== note)
  return noteList(db, note.conversation_id)
})

// Отчёты (по смыслу как у бэкенда, без часового пояса: границы дня — локальные)
route('GET', '/admin/reports/statistics', 'admin', ({ db, query }) => {
  const today = new Date()
  const iso = (date: Date) => date.toLocaleDateString('sv')
  const from = query.get('from') || iso(new Date(today.getFullYear(), today.getMonth(), 1))
  const to = query.get('to') || iso(today)
  const start = Date.parse(`${from}T00:00:00`)
  const end = Date.parse(`${to}T23:59:59.999`)
  if (Number.isNaN(start) || Number.isNaN(end) || start > end) return fieldError('from', 'Invalid period')
  const managerId = query.get('manager_id') ? Number(query.get('manager_id')) : null
  if (managerId !== null && !db.managers.some((row) => row.id === managerId)) return notFound

  type Stat = { owner: Id | null; answered: boolean; closed: boolean; response: number | null }
  const stats: Stat[] = []
  for (const conversation of db.conversations) {
    if (query.get('channel') === 'vk') continue
    const period = messagesOf(db, conversation.id).filter((row) => {
      const at = Date.parse(row.created_at)
      return at >= start && at <= end
    })
    const firstIn = period.find((row) => row.direction === 'in')
    if (!firstIn) continue
    const firstOut = period.find((row) => row.direction === 'out')
    const firstReply = period.find(
      (row) => row.direction === 'out' && Date.parse(row.created_at) >= Date.parse(firstIn.created_at),
    )
    stats.push({
      owner: firstOut?.manager_id ?? null,
      answered: Boolean(firstOut),
      closed: period.at(-1)!.direction === 'out',
      response: firstReply ? (Date.parse(firstReply.created_at) - Date.parse(firstIn.created_at)) / 1000 : null,
    })
  }
  const kpi = (rows: Stat[]) => {
    const responses = rows.flatMap((row) => (row.response === null ? [] : [row.response]))
    const closed = rows.filter((row) => row.closed).length
    return {
      conversations: rows.length,
      answered: rows.filter((row) => row.answered).length,
      closed,
      closed_percent: rows.length ? Math.round((closed / rows.length) * 100) : 0,
      average_response_seconds: responses.length
        ? Math.round(responses.reduce((sum, value) => sum + value, 0) / responses.length)
        : null,
    }
  }
  const filtered = managerId === null ? stats : stats.filter((row) => row.owner === managerId)
  const managers = activeManagers(db)
    .filter((row) => managerId === null || row.id === managerId)
    .map((row) => ({ id: row.id, name: row.name, ...kpi(filtered.filter((stat) => stat.owner === row.id)) }))
  return [
    200,
    {
      period: { from, to, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      filters: { manager_id: managerId, manager_name: managerName(db, managerId), channel: query.get('channel') ?? 'all' },
      empty: filtered.length === 0,
      kpi: kpi(filtered),
      managers: filtered.length === 0 ? [] : managers,
    },
  ]
})

// Журнал действий
function auditEvents(db: Db, filters: URLSearchParams | Record<string, unknown>) {
  const get = (name: string) =>
    filters instanceof URLSearchParams ? filters.get(name) : (filters[name] as string | null | undefined) ?? null
  const actor = get('actor')
  const action = get('action')
  let from = get('from')
  const to = get('to')
  if (!actor && !action && !from && !to) from = ago(60 * 24 * 7).slice(0, 10)
  return db.audit
    .filter(
      (row) =>
        (!actor || `${row.actor.kind}:${row.actor.id}` === actor) &&
        (!action || row.action === action) &&
        (!from || row.occurred_at >= `${from}T00:00:00`) &&
        (!to || row.occurred_at <= `${to}T23:59:59.999Z`),
    )
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id - a.id)
}
route('GET', '/admin/audit-log', 'admin', ({ db, query }) => {
  const events = auditEvents(db, query)
  const actors = new Map(db.audit.map((row) => [`${row.actor.kind}:${row.actor.id}`, row.actor]))
  return [200, { events: events.slice(0, 500), actors: [...actors.values()], total: events.length, truncated: events.length > 500 }]
})
route('POST', '/admin/audit-log/export', 'admin', ({ db, body }) => {
  const events = auditEvents(db, body)
  audit(db, actorOf(db)!, 'export', 'Выгрузка журнала действий')
  const cell = (value: string) => `"${value.replace(/"/g, '""')}"`
  const lines = [
    'Дата и время,Сотрудник,Действие,Описание,IP',
    ...events.map((row) => [row.occurred_at, row.actor.name, row.action, row.description, row.ip].map(cell).join(',')),
  ]
  return [200, new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv' })]
})

// --- перехват fetch ---------------------------------------------------------------------

const PREFIXES = ['/auth', '/admin', '/invitations', '/account', '/conversations', '/messages', '/tags', '/templates', '/managers', '/health']

async function handle(method: string, url: URL, init: RequestInit | undefined): Promise<Response> {
  const db = load()
  const found = routes.find(([routeMethod, pattern]) => routeMethod === method && pattern.test(url.pathname))
  let reply: Reply = notFound
  if (found) {
    const [, pattern, guard, handler] = found
    const params = pattern.exec(url.pathname)!.slice(1)
    const allowed =
      guard === 'any' ||
      (guard === 'user' && db.me) ||
      (guard === 'admin' && db.me?.type === 'administrator') ||
      (guard === 'manager' && db.me?.type === 'manager')
    if (!db.me && guard !== 'any') reply = [401, { detail: 'Unauthorized' }]
    else if (!allowed) reply = [403, { detail: 'Forbidden' }]
    else {
      const raw = init?.body
      let body: Record<string, unknown> = {}
      if (typeof raw === 'string') {
        try {
          body = JSON.parse(raw) as Record<string, unknown>
        } catch {
          body = {}
        }
      }
      reply = await handler({ db, body, raw, params, query: url.searchParams })
      if (method !== 'GET') save(db)
    }
  }
  const [status, data] = reply
  if (status === 204) return new Response(null, { status })
  if (data instanceof Blob) return new Response(data, { status, headers: { 'content-type': data.type } })
  return new Response(JSON.stringify(data ?? {}), { status, headers: { 'content-type': 'application/json' } })
}

export function installMockBackend() {
  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(href, window.location.origin)
    const isApi = url.origin === window.location.origin && PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
    if (!isApi) return realFetch(input, init)
    await new Promise((resolve) => window.setTimeout(resolve, 120))
    return handle((init?.method ?? 'GET').toUpperCase(), url, init)
  }
  showBanner()
}

// --- плашка демо ------------------------------------------------------------------------

let notice: HTMLElement | null = null

function notify(text: string, link?: string) {
  if (!notice) return
  notice.replaceChildren(document.createTextNode(`📨 ${text}`))
  if (link) {
    const anchor = document.createElement('a')
    anchor.href = link
    anchor.textContent = ' — открыть ссылку'
    anchor.style.color = 'inherit'
    notice.append(anchor)
  }
  notice.style.display = 'block'
}

function showBanner() {
  const box = document.createElement('div')
  box.style.cssText =
    'position:fixed;right:12px;bottom:12px;z-index:10000;max-width:340px;padding:10px 12px;' +
    'border-radius:10px;background:#1f2937;color:#f9fafb;font:12px/1.45 system-ui,sans-serif;' +
    'box-shadow:0 6px 24px rgba(0,0,0,.25)'
  if (window.matchMedia('(max-width: 600px)').matches) {
    box.style.position = 'static'
    box.style.margin = '12px auto'
  }
  const info = document.createElement('div')
  info.innerHTML =
    '<b>Демо без сервера</b> — данные в localStorage браузера.<br>' +
    'Админ: <code>admin</code> / <code>admin</code><br>' +
    'Менеджер: <code>anna@demo.logos</code> (код придёт сюда)'
  notice = document.createElement('div')
  notice.style.cssText = 'display:none;margin-top:6px;padding-top:6px;border-top:1px solid #4b5563'
  const reset = document.createElement('button')
  reset.textContent = 'Сбросить демо'
  reset.style.cssText = 'margin-top:8px;font:inherit;cursor:pointer'
  reset.onclick = () => {
    Object.keys(localStorage)
      .filter((key) => key === KEY || key.startsWith(FILE_KEY))
      .forEach((key) => localStorage.removeItem(key))
    window.location.href = BASE
  }
  box.append(info, notice, reset)
  document.body.append(box)
}
