import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { explain } from './bnb.ts'

/**
 * Runs `load` now and every `ms`. Keeps the last good value when a request fails, but never shows a value that was
 * loaded for different `deps`, such as another wallet's balance.
 */
export function usePoll<T>(load: () => Promise<T>, ms: number, deps: readonly unknown[]) {
  const [loaded, setLoaded] = useState<{ value: T; deps: readonly unknown[] }>()
  const [error, setError] = useState<string>()
  const refresh = useRef(async () => {})
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    setError(undefined)
    refresh.current = async () => {
      try {
        const value = await load()
        if (stopped) return
        setLoaded({ value, deps })
        setError(undefined)
      } catch (e) {
        if (!stopped) setError(explain(e))
      }
    }
    const loop = async () => {
      await refresh.current()
      if (!stopped) timer = setTimeout(loop, ms)
    }
    void loop()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, deps)
  const current = loaded?.deps.every((d, i) => Object.is(d, deps[i])) ? loaded.value : undefined
  return { value: current, error, refresh: () => refresh.current() }
}

/** A button for something that takes a while and can fail. */
export function Act(props: {
  run: () => Promise<unknown>
  children: ComponentChildren
  quiet?: boolean
  busy?: string
  disabled?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )
  const click = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await props.run()
    } catch (e) {
      if (mounted.current) setError(explain(e))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  return (
    <span class="act">
      <button type="button" class={props.quiet ? 'quiet' : ''} disabled={busy || props.disabled} onClick={click}>
        {busy ? (props.busy ?? 'Working…') : props.children}
      </button>
      {error && (
        <span class="error" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}

export function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      class="quiet"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1500)
      }}
    >
      {done ? 'Copied' : label}
    </button>
  )
}
