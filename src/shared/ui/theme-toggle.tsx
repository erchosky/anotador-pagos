'use client';

import { useState, useSyncExternalStore } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { cn } from './cn';

type Theme = 'light' | 'dark' | 'system';

const OPTIONS: Array<{ value: Theme; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Claro', icon: Sun },
  { value: 'dark', label: 'Oscuro', icon: Moon },
  { value: 'system', label: 'Sistema', icon: Monitor },
];

function apply(theme: Theme): void {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = theme === 'dark' || (theme === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', dark);
  if (theme === 'system') {
    localStorage.removeItem('theme');
  } else {
    localStorage.setItem('theme', theme);
  }
}

/** `localStorage` is an external store, so React subscribes to it directly. */
function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
}

function readStoredTheme(): Theme {
  const stored = localStorage.getItem('theme');
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

export function ThemeToggle() {
  // Server and first client paint agree on "system"; the stored value is read
  // straight from the store afterwards, with no cascading render.
  const stored = useSyncExternalStore(subscribe, readStoredTheme, () => 'system' as Theme);
  const [chosen, setChosen] = useState<Theme | null>(null);
  const theme = chosen ?? stored;

  const setTheme = (value: Theme) => setChosen(value);

  return (
    <div role="radiogroup" aria-label="Tema" className="inline-flex rounded-sm border border-border p-0.5">
      {OPTIONS.map((option) => {
        const Icon = option.icon;
        const active = theme === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.label}
            onClick={() => {
              setTheme(option.value);
              apply(option.value);
            }}
            className={cn(
              'flex h-7 w-9 items-center justify-center rounded-xs transition-colors',
              active ? 'bg-surface-muted text-text' : 'text-muted hover:text-text',
            )}
          >
            <Icon aria-hidden className="size-4" />
          </button>
        );
      })}
    </div>
  );
}
