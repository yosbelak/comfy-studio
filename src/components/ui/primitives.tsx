import * as Popover from '@radix-ui/react-popover';
import * as RSlider from '@radix-ui/react-slider';
import * as RSwitch from '@radix-ui/react-switch';
import * as RTooltip from '@radix-ui/react-tooltip';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useMemo, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

// ----------------------------------------------------------------- layout

/** Collapsible settings group: quiet title row, optional summary (shown even when collapsed), content below. */
export function Section({
  title,
  right,
  summary,
  children,
  className,
  defaultOpen = true,
}: {
  title: ReactNode;
  right?: ReactNode;
  summary?: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={cn('border-b border-ink-800/80 px-4 py-3', className)}>
      <div className={cn('flex min-h-6 items-center justify-between gap-2', open && 'mb-2.5')}>
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-w-0 items-center gap-1.5 rounded text-[12.5px] font-medium text-ink-200 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronDown className={cn('size-3.5 shrink-0 text-ink-500 transition-transform', !open && '-rotate-90')} />
          <h3 className="flex min-w-0 items-center gap-2 truncate">{title}</h3>
        </button>
        {open ? (right ?? summary) : summary}
      </div>
      {open && children}
    </section>
  );
}

/** Collapsed-by-default group for the controls most people never touch. */
export function Disclosure({ label, children, defaultOpen = false }: { label: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded text-[12px] text-ink-400 hover:text-ink-200 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', !open && '-rotate-90')} />
        {label}
      </button>
      {open && <div className="mt-2.5 space-y-3">{children}</div>}
    </div>
  );
}

export function FieldLabel({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-1 flex items-baseline justify-between text-[12px] text-ink-300">
      <span>{children}</span>
      {hint && <span className="font-mono text-[11px] text-ink-500">{hint}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- buttons

type Variant = 'primary' | 'ghost' | 'outline' | 'danger';
export function Button({ variant = 'outline', size = 'md', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <button
      {...p}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' && 'h-7 px-2.5 text-[12px] pointer-coarse:h-9',
        size === 'md' && 'h-8 px-3 text-[12.5px] pointer-coarse:h-10',
        size === 'lg' && 'h-11 px-4 text-[14px]',
        variant === 'primary' && 'bg-ink-100 text-ink-950 hover:bg-white',
        variant === 'outline' && 'border border-ink-700 bg-ink-850 text-ink-200 hover:border-ink-600 hover:bg-ink-800',
        variant === 'ghost' && 'text-ink-300 hover:bg-ink-800 hover:text-ink-100',
        variant === 'danger' && 'border border-danger/40 bg-danger/10 text-danger hover:bg-danger/20',
        className,
      )}
    />
  );
}

export function IconButton({ label, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Tip label={label}>
      <button
        aria-label={label}
        {...p}
        className={cn(
          'inline-flex size-7 pointer-coarse:size-10 items-center justify-center rounded-md text-ink-300 transition-colors hover:bg-ink-700 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40',
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

export function Tip({ label, children, side = 'top' }: { label: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <RTooltip.Root delayDuration={350}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content side={side} sideOffset={6} className="z-50 max-w-64 rounded-md border border-ink-700 bg-ink-850 px-2 py-1 text-[11.5px] text-ink-200 shadow-xl">
          {label}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

// ----------------------------------------------------------------- inputs

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  size = 'md',
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  className?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" className={cn('inline-flex rounded-md border border-ink-700 bg-ink-900 p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex-1 whitespace-nowrap rounded-[5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
            size === 'md' ? 'h-7 px-2.5 text-[12px] pointer-coarse:h-9' : 'h-6 px-2 text-[11.5px] pointer-coarse:h-8',
            value === o.value ? 'bg-ink-700 text-ink-100 shadow-sm' : 'text-ink-400 hover:text-ink-200',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  className,
  ...rest
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (raw: string) => {
    setDraft(null);
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    onChange(clamp(n, min, max));
  };
  return (
    <input
      {...rest}
      inputMode="decimal"
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
          onChange(clamp(Math.round((value + d) * 1000) / 1000, min, max));
        }
      }}
      className={cn(
        'h-7 w-full rounded-md border border-ink-700 bg-ink-900 px-2 font-mono text-[12px] text-ink-100 outline-none focus:border-ink-500 disabled:opacity-50 pointer-coarse:h-9',
        className,
      )}
    />
  );
}

const clamp = (v: number, min?: number, max?: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));

export function SliderField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  format,
  hint,
  accent,
  disabled,
}: {
  label: ReactNode;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  hint?: ReactNode;
  accent?: string;
  disabled?: boolean;
}) {
  return (
    <div className={cn(disabled && 'opacity-40')}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[12px] text-ink-300">
          {label} {hint && <span className="text-ink-500">· {hint}</span>}
        </span>
        <NumberInput value={value} onChange={onChange} min={min} max={max} step={step} disabled={disabled} className="h-6 w-16 text-right" aria-label={String(label)} />
      </div>
      <RSlider.Root
        disabled={disabled}
        value={[value]}
        min={min}
        max={max}
        step={step}
        onValueChange={([v]) => onChange(v)}
        className="relative flex h-4 pointer-coarse:h-8 w-full touch-none select-none items-center"
        aria-label={typeof label === 'string' ? label : undefined}
      >
        <RSlider.Track className="relative h-[3px] grow rounded-full bg-ink-700">
          <RSlider.Range className="absolute h-full rounded-full" style={{ background: accent ?? 'var(--color-accent)' }} />
        </RSlider.Track>
        <RSlider.Thumb
          className="block size-3.5 pointer-coarse:size-6 rounded-full border-2 bg-ink-950 shadow focus-visible:outline-2 focus-visible:outline-accent"
          style={{ borderColor: accent ?? 'var(--color-accent)' }}
          title={format ? format(value) : String(value)}
        />
      </RSlider.Root>
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[12px] text-ink-300', disabled && 'opacity-40')}>
      <RSwitch.Root
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="relative h-[18px] w-8 shrink-0 rounded-full bg-ink-700 transition-colors focus-visible:outline-2 focus-visible:outline-accent data-[state=checked]:bg-accent"
      >
        <RSwitch.Thumb className="block size-3.5 translate-x-0.5 rounded-full bg-ink-200 transition-transform data-[state=checked]:translate-x-[16px] data-[state=checked]:bg-ink-950" />
      </RSwitch.Root>
      {label}
    </label>
  );
}

// ------------------------------------------------------------- model picker

/** Searchable picker for model files, grouped by sub-folder (KREA2\, MOSS\, ...). */
export function ModelPicker({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  allowNone,
  filter,
  className,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  placeholder?: string;
  allowNone?: string;
  filter?: (name: string) => boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const list = useMemo(() => {
    const base = filter && !all ? options.filter(filter) : options;
    const needle = q.toLowerCase();
    const hits = needle ? base.filter((o) => o.toLowerCase().includes(needle)) : base;
    const groups = new Map<string, string[]>();
    for (const o of hits) {
      const i = Math.max(o.lastIndexOf('\\'), o.lastIndexOf('/'));
      const g = i > 0 ? o.slice(0, i) : '·';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(o);
    }
    return [...groups.entries()];
  }, [options, q, filter, all]);
  const missing = value && !options.includes(value);
  const short = (v: string) => v.replace(/^.*[\\/]/, '').replace(/\.(safetensors|ckpt|pt|gguf)$/, '');

  return (
    <Popover.Root open={open} onOpenChange={(o) => (setOpen(o), o || setQ(''))}>
      <Popover.Trigger asChild>
        <button
          className={cn(
            'flex h-8 pointer-coarse:h-10 w-full items-center justify-between gap-2 rounded-md border border-ink-700 bg-ink-900 px-2.5 text-left text-[12.5px] hover:border-ink-600 focus-visible:outline-2 focus-visible:outline-accent',
            missing && 'border-danger/60',
            className,
          )}
          title={value || placeholder}
        >
          <span className={cn('truncate', !value && 'text-ink-500')}>{value ? short(value) : (allowNone ?? placeholder)}</span>
          <ChevronDown className="size-3.5 shrink-0 text-ink-500" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-50 flex max-h-[min(420px,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] min-w-72 flex-col overflow-hidden rounded-lg border border-ink-700 bg-ink-850 shadow-2xl"
        >
          <div className="flex items-center gap-2 border-b border-ink-700 px-2.5">
            <Search className="size-3.5 text-ink-500" />
            <input
              autoFocus={!matchMedia('(pointer: coarse)').matches}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search files…"
              className="h-9 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-ink-500"
            />
            {filter && (
              <button className="text-[11px] text-ink-400 hover:text-ink-200" onClick={() => setAll((a) => !a)}>
                {all ? 'Matching only' : 'Show all'}
              </button>
            )}
          </div>
          <div className="overflow-y-auto p-1">
            {allowNone && (
              <Item active={!value} onClick={() => (onChange(''), setOpen(false))}>
                <span className="text-ink-400">{allowNone}</span>
              </Item>
            )}
            {list.length === 0 && <div className="px-3 py-6 text-center text-[12px] text-ink-500">No files match.</div>}
            {list.map(([group, items]) => (
              <div key={group}>
                <div className="px-2 pb-1 pt-2 font-mono text-[10.5px] uppercase tracking-wider text-ink-500">{group}</div>
                {items.map((o) => (
                  <Item key={o} active={o === value} onClick={() => (onChange(o), setOpen(false))}>
                    {short(o)}
                  </Item>
                ))}
              </div>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Item({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 pointer-coarse:py-2.5 text-left text-[12.5px] hover:bg-ink-700', active && 'text-accent')}
    >
      <Check className={cn('size-3 shrink-0', active ? 'opacity-100' : 'opacity-0')} />
      <span className="truncate">{children}</span>
    </button>
  );
}
