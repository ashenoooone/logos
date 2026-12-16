import { Container } from '@mantine/core'

import { InboxPanel } from '@/modules/inbox'

export function InboxPage() {
  return (
    <Container className="logos-inbox" size={1600} py="lg" px="md">
      <InboxPanel />
    </Container>
  )
}
