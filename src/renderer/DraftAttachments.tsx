import type { UiNode } from '../ui/jsx-runtime';
import { ImageBlock } from './ChatImage';
import { Icon } from './Icons';

export function DesktopAttachments({ tree }: { tree: UiNode | null }) {
  if (tree?.kind === 'button' && tree.props.attachmentAction === 'choose') {
    return <button className="icon-button composer-attach" type="button" title={tree.props.label} aria-label={tree.props.label}
      disabled={tree.props.disabled} onClick={tree.props.onPress}><Icon name="image" /></button>;
  }
  if (tree?.kind !== 'column') return null;
  const group = tree.props.attachments;
  if (group?.group === 'recovery') {
    return tree.props.children.map(node => node.kind === 'button' &&
      <button className="inline-action" key={node.props.attachmentAction} type="button" disabled={node.props.disabled}
        onClick={node.props.onPress}>{node.props.label}</button>);
  }
  if (group?.group !== 'list') return null;
  return <div className="attachments" role="group" aria-label={group.label}>
    {tree.props.children.map(item => item.kind === 'column' && <div className="attachment" key={item.key}>
      {item.props.children.map(node => {
        if (node.kind === 'image') return <ImageBlock key="preview" image={node.props.image} alt={node.props.alt} thumbnail />;
        if (node.kind === 'button') return <button key="remove" className="icon-button attachment-remove" type="button" aria-label={node.props.label}
          title="Remove image" disabled={node.props.disabled} onClick={node.props.onPress}><Icon name="close" width={13} height={13} /></button>;
        return null;
      })}
    </div>)}
  </div>;
}
