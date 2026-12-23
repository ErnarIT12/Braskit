import { MAX_AGENT_MESSAGE_TEXT } from '@braskit/contracts'
import { Button } from '@braskit/ui'
import { ArrowUpIcon } from 'lucide-react'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'

export function ReviewDraftInput(props: {
  draft: string
  input: RefObject<HTMLTextAreaElement | null>
  disabled: boolean
  sendDisabled: boolean
  disclosureId: string
  change(text: string): void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex items-end gap-2">
      <textarea
        ref={props.input}
        rows={3}
        maxLength={MAX_AGENT_MESSAGE_TEXT}
        className="min-w-0 flex-1 resize-y rounded-(--bk-radius) border border-border bg-bg p-2 focus:border-accent"
        aria-label={t('panel.agent.task')}
        aria-describedby={props.disclosureId}
        placeholder={t('panel.agent.task')}
        value={props.draft}
        disabled={props.disabled}
        onChange={(event) => props.change(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
      />
      <Button
        type="submit"
        disabled={props.sendDisabled}
        aria-label={t('panel.agent.send')}
        size="icon"
      >
        <ArrowUpIcon aria-hidden="true" />
      </Button>
    </div>
  )
}
