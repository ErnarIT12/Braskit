import type { ReactElement } from 'react'

export type Choice<V extends string> = { value: V; label: string }

/** One choice out of a few, as radio buttons: a group that the keyboard and screen readers know. */
export function ChoiceGroup<V extends string>(props: {
  name: string
  legend: string
  /** For a group right under a heading that says the same: screen readers still get the legend. */
  hideLegend?: boolean
  value: V
  choices: readonly Choice<V>[]
  onChange(value: V): void
}): ReactElement {
  return (
    <fieldset className="flex flex-col gap-(--bk-space-2)">
      <legend className={props.hideLegend ? 'sr-only' : 'mb-(--bk-space-1) text-sm text-muted'}>
        {props.legend}
      </legend>
      <div className="flex flex-wrap gap-x-(--bk-space-5) gap-y-(--bk-space-2)">
        {props.choices.map((choice) => (
          <label key={choice.value} className="flex items-center gap-(--bk-space-2) text-sm">
            <input
              type="radio"
              className="size-4 accent-accent"
              name={props.name}
              value={choice.value}
              checked={props.value === choice.value}
              onChange={() => props.onChange(choice.value)}
            />
            {choice.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
