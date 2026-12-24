import { Button } from '@braskit/ui'
import type { GitHubList, GitHubFilter } from '@braskit/contracts'
import type { FormEvent, RefObject } from 'react'
import { useTranslation } from 'react-i18next'
export function GitHubQueryForm({
  formRef,
  repositoryInput,
  repository,
  list,
  filter,
  busy,
  hasPage,
  ready,
  submit,
  canEditQuery,
  forget,
  setRepository,
  setList,
  setFilter,
}: {
  formRef: RefObject<HTMLFormElement | null>
  repositoryInput: RefObject<HTMLInputElement | null>
  repository: string
  list: GitHubList
  filter: GitHubFilter
  busy: boolean
  hasPage: boolean
  ready: boolean
  submit(event: FormEvent<HTMLFormElement>): void
  canEditQuery(source: HTMLElement): boolean
  forget(clearPermission?: boolean): void
  setRepository(value: string): void
  setList(value: GitHubList): void
  setFilter(value: GitHubFilter): void
}) {
  const { t } = useTranslation()
  return (
    <form ref={formRef} onSubmit={submit} className="space-y-2">
      <label className="grid gap-1">
        <span>{t('panel.github.repository')}</span>
        <input
          ref={repositoryInput}
          className="w-full min-w-0 rounded-(--bk-radius) border border-border bg-surface p-2"
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={140}
          placeholder="owner/repo"
          value={repository}
          onChange={(event) => {
            if (!canEditQuery(event.currentTarget)) return
            const value = event.currentTarget.value
            forget(true)
            setRepository(value)
          }}
        />
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 gap-1">
          <span>{t('panel.github.list')}</span>
          <select
            className="w-full rounded-(--bk-radius) border border-border bg-surface p-1"
            value={list}
            onChange={(event) => {
              if (!canEditQuery(event.currentTarget)) return
              const value = event.currentTarget.value
              forget()
              setList(value === 'pulls' ? 'pulls' : 'issues')
            }}
          >
            <option value="issues">{t('panel.github.issues')}</option>
            <option value="pulls">{t('panel.github.pulls')}</option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1">
          <span>{t('panel.github.filter')}</span>
          <select
            className="w-full rounded-(--bk-radius) border border-border bg-surface p-1"
            value={filter}
            onChange={(event) => {
              if (!canEditQuery(event.currentTarget)) return
              const value = event.currentTarget.value
              forget()
              setFilter(value === 'closed' || value === 'all' ? value : 'open')
            }}
          >
            <option value="open">{t('panel.github.state.open')}</option>
            <option value="closed">{t('panel.github.state.closed')}</option>
            <option value="all">{t('panel.github.all')}</option>
          </select>
        </label>
        <Button
          type="submit"
          variant="secondary"
          disabled={!repository.trim()}
          aria-disabled={busy}
          className="aria-disabled:opacity-50"
        >
          {t(ready ? 'panel.github.refresh' : 'panel.github.load')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={!repository && !hasPage}
          onClick={(event) => {
            if (!canEditQuery(event.currentTarget)) return
            forget(true)
            setRepository('')
            setList('issues')
            setFilter('open')
            repositoryInput.current?.focus()
          }}
        >
          {t('panel.github.clear')}
        </Button>
      </div>
    </form>
  )
}
