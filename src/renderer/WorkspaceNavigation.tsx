import type { KeyboardEvent, MouseEvent } from 'react';
import type { Selection } from '../shared/api';
import type { ButtonProps, LayoutProps, UiNode } from '../ui/jsx-runtime';
import { Icon } from './Icons';
import { SessionName } from './SessionName';

const activityIcons = { running: 'spinner', finished: 'check', attention: 'alert' } as const;

type Target = { projectId: string; sessionId?: string };

type Props = {
  tree: UiNode;
  modifier: string;
  docked: boolean;
  removing: boolean;
  renamingId?: string;
  onRename: (selection: Selection) => void;
  onFinishRename: (title: string | undefined, restoreFocus: boolean) => void;
  onContext: (event: MouseEvent<HTMLButtonElement>, target: Target, title: string) => void;
  onAction: (event: KeyboardEvent<HTMLButtonElement>, target: Target, title: string) => boolean;
  onNavigate: (event: KeyboardEvent<HTMLElement>) => void;
};

type Layout = { props: LayoutProps; key?: string | number };

function layout(node: UiNode | undefined): Layout | undefined {
  return node?.kind === 'column' || node?.kind === 'row' ? node : undefined;
}

function navButton(nodes: UiNode[], kind: NonNullable<ButtonProps['navigation']>['kind']) {
  for (const node of nodes) {
    if (node.kind === 'button' && node.props.navigation?.kind === kind) return node.props;
  }
}

export function DesktopNavigation({ tree, modifier, docked, removing, renamingId,
  onRename, onFinishRename, onContext, onAction, onNavigate }: Props) {
  const nodes = layout(tree)?.props.children ?? [];
  const heading = layout(nodes.find(node => layout(node)?.props.navigation?.kind === 'heading'));
  const scroll = nodes.find(node => node.kind === 'scrollarea');
  const projects = scroll?.kind === 'scrollarea' ? layout(scroll.props.children[0])?.props.children ?? [] : [];
  const search = navButton(heading?.props.children ?? [], 'search');
  const open = navButton(heading?.props.children ?? [], 'open');

  function renderSession(button: ButtonProps) {
    const info = button.navigation;
    if (info?.kind !== 'session') return null;
    const { id, projectId } = info.session;
    const target = { projectId, sessionId: id };
    const indent = Math.min(info.depth, 8) * 12;
    const description = [info.parentId && `Branch of ${info.parentTitle}`, info.status].filter(Boolean).join(' · ');
    return <li className="nav-item nav-session-item" key={id} data-parent-session={info.parentId} style={{ paddingInlineStart: indent }}>
      {info.depth > 0 && <span className="nav-session-guides" aria-hidden="true" style={{ width: indent }} />}
      {renamingId === id ? <SessionName title={button.label} onFinish={onFinishRename} />
        : <button className="nav-row nav-session-row" id={`nav-session-${id}`} type="button"
          title={docked ? `${button.label} · Double-click or press F2 to rename` : button.label}
          aria-current={button.selected ? 'true' : undefined} aria-keyshortcuts="F2 ArrowLeft ArrowRight Delete Backspace ContextMenu Shift+F10"
          onContextMenu={event => onContext(event, target, button.label)} aria-description={description || undefined}
          onKeyDown={event => {
            if (onAction(event, target, button.label) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              document.getElementById(info.parentId ? `nav-session-${info.parentId}` : `nav-project-${projectId}`)?.focus();
            } else if (event.key === 'ArrowRight' && info.childId) {
              event.preventDefault();
              document.getElementById(`nav-session-${info.childId}`)?.focus();
            } else if (event.key === 'F2' && !removing) {
              event.preventDefault();
              onRename(target);
            }
          }} onDoubleClick={docked && !removing ? () => onRename(target) : undefined} onClick={button.onPress}>
          <span>{button.label}</span>
          {info.status && <span className="nav-session-status" data-activity={info.activity} title={info.status} aria-hidden="true">
            <Icon name={info.activity ? activityIcons[info.activity] : 'edit'} width={14} height={14} />
          </span>}
        </button>}
    </li>;
  }

  function renderIssue(node: Layout, kind: 'session-error' | 'sessions-loading' | 'project-error') {
    const message = node.props.children.find(child => child.kind === 'text');
    const retry = navButton(node.props.children, kind === 'project-error' ? 'retry-projects' : 'retry-sessions');
    const label = message?.kind === 'text' ? message.props.children : undefined;
    const action = retry && <button className="inline-action" type="button" onClick={retry.onPress}>{retry.label}</button>;
    if (kind === 'project-error') return <p className="nav-empty" role="alert">{label} {action}</p>;
    return <li key={kind} className="nav-empty"><span role={kind === 'session-error' ? 'alert' : 'status'}>{label}</span> {action}</li>;
  }

  function renderProject(node: UiNode) {
    const region = layout(node);
    const info = region?.props.navigation;
    if (!region || info?.kind !== 'project') return null;
    const { project: { id, name, directory }, expanded, active } = info;
    const target = { projectId: id };
    const branchId = `nav-sessions-${id}`;
    const controls = layout(region.props.children[0])?.props.children ?? [];
    const branch = layout(region.props.children[1]);
    const toggle = navButton(controls, 'toggle');
    const select = navButton(controls, 'project');
    const create = navButton(controls, 'new-session');
    const unsent = create?.navigation?.kind === 'new-session' && create.navigation.unsent;
    return <li className="nav-project-node" key={id}>
      <div className="nav-item nav-project-row" data-active={active || undefined}>
        {toggle && <button className="icon-button nav-disclosure" type="button" aria-label={toggle.label}
          aria-expanded={expanded} aria-controls={expanded ? branchId : undefined} onClick={toggle.onPress}>
          <Icon name="chevron" width={14} height={14} />
        </button>}
        {select && <button className="nav-row" id={`nav-project-${id}`} type="button" title={directory}
          aria-description={directory} aria-current={select.selected ? 'true' : undefined}
          aria-keyshortcuts="ArrowLeft ArrowRight Delete Backspace ContextMenu Shift+F10"
          onContextMenu={event => onContext(event, target, name)} onKeyDown={event => {
            if (onAction(event, target, name) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const into = event.key === 'ArrowRight';
            if (into && expanded) document.getElementById(branchId)?.querySelector<HTMLButtonElement>('.nav-session-row')?.focus();
            else if (into !== expanded) toggle?.onPress();
          }} onClick={select.onPress}><span>{select.label}</span></button>}
        {create && <button className="icon-button nav-new-session" type="button" data-draft={unsent || undefined}
          aria-label={`${create.label} in ${name}`} title={create.label} disabled={create.disabled}
          onClick={create.onPress}>{unsent ? 'Draft' : <Icon name="plus" width={14} height={14} />}</button>}
      </div>
      {branch && <ul className="nav-children" id={branchId} aria-label={`${name} sessions`}>
        {branch.props.children.map(child => {
          if (child.kind === 'button') return renderSession(child.props);
          const issue = layout(child);
          const kind = issue?.props.navigation?.kind;
          if (issue && (kind === 'session-error' || kind === 'sessions-loading')) return renderIssue(issue, kind);
          return null;
        })}
      </ul>}
    </li>;
  }

  const projectError = projects.map(layout).find(node => node?.props.navigation?.kind === 'project-error');
  return <>
    <div className="nav-header">
      <h2 id="nav-projects-label">Projects</h2>
      <div className="nav-header-actions">
        {search && <button className="icon-button" id="nav-search-sessions" type="button" aria-label={search.label}
          title={`${search.label} (${modifier}K)`} disabled={search.disabled} onClick={search.onPress}><Icon name="search" /></button>}
        {open && <button className="icon-button" id="nav-open-project" type="button" aria-label={open.label}
          title={`Open folder (${modifier}O)`} disabled={open.disabled} onClick={open.onPress}><Icon name="plus" /></button>}
      </div>
    </div>
    <nav className="nav-scroll" aria-labelledby="nav-projects-label" aria-busy={removing} onKeyDown={onNavigate}>
      <ul className="nav-tree">{projects.map(renderProject)}</ul>
      {projectError && renderIssue(projectError, 'project-error')}
    </nav>
  </>;
}
