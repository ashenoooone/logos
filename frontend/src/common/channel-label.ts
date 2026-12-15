export const TELEGRAM_LABEL = 'Telegram'

export function channelLabel(channel: string, name?: string | null): string {
  const label = channel === 'telegram' ? TELEGRAM_LABEL : channel === 'vk' ? 'ВКонтакте' : channel
  return name ? `${label} · ${name}` : label
}
