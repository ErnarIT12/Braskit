import { getDraftCodingAvailability } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import type { PanelWindowLocation } from '@braskit/workbench'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConnection, useSession } from '../../providers.tsx'
import { useReviewSendOrigin } from '../../review-send-origin.ts'

type Phase = 'unavailable' | 'checking' | 'configured' | 'notConfigured'

export function DraftCodingConnection({
  location,
}: {
  location?: PanelWindowLocation | undefined
}) {
  const { t } = useTranslation()
  const client = useSession()
  const connection = useConnection()
  const origin = useReviewSendOrigin(location)
  const generation = useRef<object>({})
  const waiting = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [phase, setPhase] = useState<Phase | null>(null)
  useLayoutEffect(() => {
    const retire = () => {
      generation.current = {}
      waiting.current = false
      setPhase(null)
    }
    retire()
    const offLink = client.connection.subscribe(retire)
    const offDock = location?.onChange(retire)
    return () => {
      generation.current = {}
      waiting.current = false
      offLink()
      offDock?.()
    }
  }, [client, connection, location])
  const ready =
    connection.status === 'open' && connection.session.scopes.includes('read') && !origin.outside
  async function check(button: HTMLButtonElement) {
    if (
      !ready ||
      waiting.current ||
      trigger.current !== button ||
      !button.isConnected ||
      button.ownerDocument !== window.document ||
      !origin.permits() ||
      client.connection.getState() !== connection
    )
      return
    const lease = generation.current
    waiting.current = true
    setPhase('checking')
    function current() {
      return (
        generation.current === lease &&
        trigger.current === button &&
        button.isConnected &&
        client.connection.getState() === connection &&
        origin.permits()
      )
    }
    try {
      const result = await client.rpc.call(getDraftCodingAvailability, {})
      const parsed = getDraftCodingAvailability.result.safeParse(result)
      if (current())
        setPhase(
          parsed.success
            ? parsed.data.configured
              ? 'configured'
              : 'notConfigured'
            : 'unavailable',
        )
    } catch {
      if (current()) setPhase('unavailable')
    } finally {
      if (generation.current === lease) waiting.current = false
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
      <h3 className="font-medium">{t('panel.settings.draftCoding.title')}</h3>
      <p className="text-sm text-muted">{t('panel.settings.draftCoding.description')}</p>
      <div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
          ref={trigger}
          disabled={!ready || phase === 'checking'}
          onClick={(event) => void check(event.currentTarget)}
        >
          {t('panel.settings.draftCoding.check')}
        </Button>
      </div>
      <p
        role="status"
        aria-label={t('panel.settings.draftCoding.title')}
        className="text-sm text-muted"
      >
        {t(`panel.settings.draftCoding.state.${ready ? (phase ?? 'unknown') : 'unavailable'}`)}
      </p>
    </div>
  )
}
