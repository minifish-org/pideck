import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ModelOption, Thinking } from '../shared/api';
import type { ButtonProps, LayoutProps } from '../ui/jsx-runtime';
import { loadPickerModels, modelPickerResults, ModelPickerView, type ModelLoadState } from '../ui/ModelPickerView';
import { Icon } from './Icons';

function contextLabel(tokens: number) {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: tokens < 1_000_000 ? 0 : 2 })
    .format(tokens).replace('K', 'k');
}

function ModelOptionButton({ option: { modelPicker: action, selected, onPress } }: { option: ButtonProps }) {
  if (!action) return null;
  const { option, first, description } = action;
  return <button className="model-option" type="button" tabIndex={first ? 0 : -1}
    aria-label={description} title={description}
    aria-current={selected ? 'true' : undefined} onClick={onPress}>
    <span className="model-option-label"><strong>{option.name}</strong>
      <small className="model-option-meta" aria-hidden="true">
        {option.contextWindow ? <span title={`${option.contextWindow.toLocaleString()} token context`}>{contextLabel(option.contextWindow)}</span> : null}
        <span className="model-capability" title={option.supportsImages ? 'Supports images' : undefined}>
          {option.supportsImages && <Icon name="picture" width={13} height={13} />}
        </span>
      </small>
    </span>
    <Icon className="model-option-mark" name="check" />
  </button>;
}

function ThinkingSlider({ id, section }: { id: string; section: LayoutProps }) {
  const label = section.children.find(node => node.kind === 'text')?.props.children;
  const choices = section.children.filter(node => node.kind === 'button');
  const selected = Math.max(0, choices.findIndex(node => node.props.selected));
  const currentLabel = choices[selected]?.props.label;
  return <div className="model-effort">
    <div className="model-effort-heading">
      <label htmlFor={id}>{label}</label>
      <span aria-hidden="true">{currentLabel}</span>
    </div>
    <input id={id} type="range" min={0} max={choices.length - 1} step={1} value={selected}
      aria-valuetext={currentLabel} onChange={event => choices[Number(event.target.value)]?.props.onPress()} />
    <div className="model-effort-labels" aria-hidden="true">
      <span>{choices[0]?.props.label}</span>
      <span>{choices.at(-1)?.props.label}</span>
    </div>
  </div>;
}

export function ModelPicker({ id, models, selected, label, description, thinking, onThinkingChange, onChoose, onLoadSavedModels }: {
  id: string;
  models: ModelOption[];
  selected: ModelOption | undefined;
  label: ReactNode;
  description: string;
  thinking?: Thinking;
  onThinkingChange: (level: Thinking) => void;
  onChoose: (option: ModelOption) => void;
  onLoadSavedModels?: () => Promise<ModelOption[]>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const saved = useRef<ModelLoadState>({});
  const [, redraw] = useState(0);
  const deferredQuery = useDeferredValue(query.trim());
  const modelResults = useMemo(() => open ? modelPickerResults(models, selected, deferredQuery) : undefined,
    [open, models, selected, deferredQuery]);

  useLayoutEffect(() => {
    if (open) search.current?.focus({ preventScroll: true });
  }, [open]);

  function close() {
    panel.current?.hidePopover();
    trigger.current?.focus();
  }

  const load = () => loadPickerModels(saved.current, onLoadSavedModels, () => redraw(value => value + 1));
  const tree = open ? ModelPickerView({ models, selected, thinking, query, resultsQuery: deferredQuery, results: modelResults, onQuery: setQuery, onChoose,
    onThinkingChange, onClose: close, load: onLoadSavedModels ? saved.current : undefined,
    onRetry: onLoadSavedModels ? () => {
      search.current?.focus({ preventScroll: true });
      void load();
    } : undefined,
  }) : undefined;
  const content = tree?.kind === 'column' ? tree.props.children : [];
  const field = content.find(node => node.kind === 'textarea')?.props;
  const loadRow = content.find(node => node.kind === 'row');
  const loadSection = loadRow?.props.modelPicker;
  const loadText = loadRow?.props.children.find(node => node.kind === 'column')?.props.children.find(node => node.kind === 'text');
  const retry = loadRow?.props.children.find(node => node.kind === 'button')?.props;
  const resultSections = content.find(node => node.kind === 'scrollarea')?.props.children.filter(node => node.kind === 'column');
  const results = resultSections?.find(node => node.props.modelPicker?.area === 'results');
  const effort = resultSections?.find(node => node.props.modelPicker?.area === 'thinking');

  return <>
    <button className="model-trigger" type="button" ref={trigger} aria-label="Model" aria-description={description}
      title={description} popoverTarget={id}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' || panel.current?.matches(':popover-open')) return;
        event.preventDefault();
        event.currentTarget.click();
      }}>
      {label}<Icon name="down" width={12} height={12} />
    </button>
    <div className="chat-popover model-popover" id={id} popover="auto" role="region" aria-label="Choose a model" ref={panel}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && event.relatedTarget !== trigger.current
          && !event.currentTarget.contains(event.relatedTarget) && event.currentTarget.matches(':popover-open')) {
          event.currentTarget.hidePopover();
        }
      }}
      onToggle={(event) => {
        const visible = event.newState === 'open';
        setOpen(visible);
        if (visible) void load();
        else setQuery('');
      }}>
      {field && <>
        <div className="model-search">
          <Icon name="search" width={15} height={15} />
          <input type="search" ref={search} aria-label={field.label} placeholder={field.placeholder} value={field.value}
            onChange={event => field.onChange(event.target.value)} onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                if (field.modelSearchReady) {
                  panel.current?.querySelector<HTMLButtonElement>('.model-option')?.focus();
                  field.onSubmit();
                }
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                panel.current?.querySelector<HTMLButtonElement>('.model-option')?.focus();
              }
            }} />
        </div>
        {loadSection?.area === 'load' && <div className="model-load-status" role={loadSection.failed ? 'alert' : 'status'}>
          {loadSection.failed ? <span>{loadText?.props.children}</span> : loadText?.props.children}
          {retry && <button className="inline-action" type="button" onClick={retry.onPress}>{retry.label}</button>}
        </div>}
        <div className="model-results" onKeyDown={event => {
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
          const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.model-option')];
          const index = options.findIndex(option => option === document.activeElement);
          if (index < 0) return;
          event.preventDefault();
          const next = options[{ ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: options.length - 1 }[event.key]!];
          if (next) next.focus();
          else if (event.key === 'ArrowUp') search.current?.focus();
        }}>
          {results?.props.children.map(group => {
            if (group.kind === 'text') return <p className="model-empty" key="empty">{group.props.children}</p>;
            if (group.kind !== 'column' || group.props.modelPicker?.area !== 'group') return null;
            const { provider, label } = group.props.modelPicker;
            return <div className="model-group" key={provider} role="group" aria-label={`${label} models`}>
              <div className="model-group-label" aria-hidden="true">{label}</div>
              <ul>{group.props.children.map(option =>
                option.kind === 'button' && <li key={option.key}><ModelOptionButton option={option.props} /></li>)}</ul>
            </div>;
          })}
        </div>
        {effort && <ThinkingSlider id={`${id}-thinking`} section={effort.props} />}
      </>}
    </div>
  </>;
}
