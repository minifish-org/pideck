/** @jsxImportSource . */
import type { ModelOption, Thinking } from '../shared/api';
import { modelKey } from './chat';
import { readableError } from './conversation';
import { Button, Column, Row, ScrollArea, Text, Textarea } from './jsx-runtime';

export const thinkingLabels: Record<Thinking, string> = {
  off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum',
};

export type ModelPickerRegion = { area: 'group'; provider: string; label: string }
  | { area: 'load'; failed: boolean }
  | { area: 'results' | 'thinking' };

export type ModelPickerAction = { option: ModelOption; first: boolean; description: string };

export type ModelLoadState = { pending?: boolean; error?: string };

export async function loadPickerModels(state: ModelLoadState, load: (() => Promise<unknown>) | undefined, changed: () => void) {
  if (!load || state.pending) return;
  state.pending = true;
  state.error = undefined;
  changed();
  try { await load(); }
  catch (error) { state.error = readableError(error); }
  finally {
    state.pending = false;
    changed();
  }
}

export function modelPickerResults(models: readonly ModelOption[], selected: ModelOption | undefined, resultsQuery: string) {
  const currentKey = selected && modelKey(selected);
  const available = models.filter(({ configured }) => configured);
  const words = resultsQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const results = words.length ? available.filter(model => {
    const label = `${model.name} ${model.providerName} ${model.provider} ${model.id}`.toLocaleLowerCase();
    return words.every(word => label.includes(word));
  }) : available.toSorted((left, right) =>
    Number(modelKey(right) === currentKey) - Number(modelKey(left) === currentKey));
  const groups = new Map<string, ModelOption[]>();
  for (const option of results) {
    const group = groups.get(option.provider);
    if (group) group.push(option);
    else groups.set(option.provider, [option]);
  }
  return { currentKey, groups, available: available.length, first: results.at(0) };
}

export function ModelPickerView({ models, selected, thinking, query, resultsQuery = query, focusRequest,
  results = modelPickerResults(models, selected, resultsQuery),
  onQuery, onChoose, onThinkingChange, onClose, load, onRetry, empty }: {
  models: readonly ModelOption[];
  selected?: ModelOption;
  thinking?: Thinking;
  query: string;
  resultsQuery?: string;
  results?: ReturnType<typeof modelPickerResults>;
  focusRequest?: number;
  onQuery: (query: string) => void;
  onChoose: (option: ModelOption) => void;
  onThinkingChange: (level: Thinking) => void;
  onClose: () => void;
  load?: ModelLoadState;
  onRetry?: () => void;
  empty?: string;
}) {
  const { currentKey, groups, available, first } = results;
  const searchReady = Boolean(query.trim() && query.trim() === resultsQuery.trim() && first);

  function choose(option: ModelOption) {
    onChoose(option);
    if (option.thinking.length <= 1) onClose();
  }

  return <Column grow gap={1}>
    <Textarea key="search" label="Search models" placeholder="Search models or providers…" value={query}
      focusRequest={focusRequest} modelSearchReady={searchReady} onChange={onQuery}
      onSubmit={() => { if (searchReady && first) choose(first); }} />
    {(load?.pending || load?.error) && <Row key="load" gap={1} modelPicker={{ area: 'load', failed: Boolean(load.error) }}>
      <Column grow><Text variant="status">{load.pending ? 'Loading saved models…' : load.error!}</Text></Column>
      {!load.pending && onRetry && <Button label="Retry" onPress={onRetry} />}
    </Row>}
    <ScrollArea key="results" label="Model results" grow>
      <Column key="groups" gap={1} modelPicker={{ area: 'results' }}>
        {[...groups].map(([provider, options]) => {
          const label = options[0]!.providerName;
          return <Column key={provider} modelPicker={{ area: 'group', provider, label }}>
            <Text variant="label">{label}</Text>
            {options.map(option => {
              const description = [option.name, label,
                option.contextWindow && `${option.contextWindow.toLocaleString()} token context`,
                option.supportsImages && 'Supports images'].filter(Boolean).join(' · ');
              return <Button key={modelKey(option)} label={option.name} variant="session" selected={modelKey(option) === currentKey}
                modelPicker={{ option, first: option === first, description }} onPress={() => choose(option)} />;
            })}
          </Column>;
        })}
        {!first && !load?.pending && !onRetry &&
          <Text variant="muted">{available ? 'No models match your search.' : empty ?? 'No models are available.'}</Text>}
      </Column>
      {thinking && selected?.configured && selected.thinking.length > 1 &&
        <Column key="thinking" modelPicker={{ area: 'thinking' }}>
          <Text variant="label">Thinking level</Text>
          {selected.thinking.map(level =>
            <Button key={level} label={thinkingLabels[level]} selected={level === thinking} variant="session"
              onPress={() => onThinkingChange(level)} />)}
        </Column>}
    </ScrollArea>
  </Column>;
}
