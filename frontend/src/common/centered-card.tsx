import type { ReactNode } from 'react'

/**
 * Экран входа и приглашения: тёмный брендовый блок слева, форма на светлом
 * фоне справа; на телефоне — друг под другом.
 */
export function CenteredCard({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="logos-auth">
      <section className="logos-auth-hero">
        <div className="logos-auth-brand">
          <span className="logos-brand-mark" aria-hidden="true" />
          Logos
        </div>
        <div className="logos-auth-hero-body">
          <p className="logos-auth-kicker">Единое окно для общения с клиентами</p>
          <h1 className="logos-auth-title">{title}</h1>
          {description && <p className="logos-auth-description">{description}</p>}
          <ul className="logos-auth-points">
            <li>Сообщения из мессенджеров в одном рабочем окне</li>
            <li>Ответы команды, заметки и история обращений</li>
            <li>Понятная статистика и контроль скорости ответа</li>
          </ul>
        </div>
        <p className="logos-auth-foot">Logos · рабочее место менеджера</p>
      </section>
      <main className="logos-auth-panel">
        <div className="logos-auth-card">{children}</div>
      </main>
    </div>
  )
}
