/**
 * Embedding by id (DIAGRAMS_TDD.md, Embedding in Stacks): a paragraph that is
 * only an entity id, or its /e/ address, shows that entity: a document as its
 * embed view, anything else as its default view. The document passes itself
 * as the placement's context, which is how any embedded view knows it is
 * embedded. An id of another deployment is a preview card; an id inside a
 * sentence is a preview chip; an id inside an embed, or the document's own,
 * stays a link.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ENTITY_PREVIEW_ATTRIBUTE, EntityView, OpenLink, PreviewCard, entityPath, findEntityId, remarkEntityIds } from '@graphcore/react-kernel';
import { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { DocumentEmbed } from './handles';

const ID = /^\s*(?:gc:\/\/|\/e\/)([a-z0-9]+)\/([a-z0-9]+)\s*$/;

/** The remark plugins of a document's Markdown: GFM, and bare ids as preview links. */
export const REMARK_PLUGINS = [remarkGfm, remarkEntityIds];

/** Keeps entity ids as link targets, which react-markdown would otherwise drop as an unknown protocol. */
export const urlTransform = (url: string): string => (url.startsWith('gc://') ? url : defaultUrlTransform(url));

/** The entity id a paragraph's text names on its own, with its backend. */
export function embeddedId(text: string): { id: string; backend: string } | null {
  const found = ID.exec(text);
  return found ? { id: `gc://${found[1]}/${found[2]}`, backend: found[1] } : null;
}

export const backendOf = (entityId: string): string => entityId.replace(/^gc:\/\//, '').split('/')[0];

const textOf = (children: ReactNode): string | null =>
  typeof children === 'string' ? children
    : Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? children[0] : null;

type Hast = { type: string; tagName?: string; value?: string; children?: Hast[]; position?: { start?: { offset?: number } } };
type ParagraphProps = { node?: Hast; children?: ReactNode } & React.HTMLAttributes<HTMLParagraphElement>;
type LinkProps = { node?: Hast; children?: ReactNode; href?: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>;

/** A paragraph's text when it is plain text alone, as the reading view renders it: runs in `<span data-src>`, no marks. */
const plainText = (node: Hast | undefined): string | null => {
  if (!node?.children) return null;
  let text = '';
  for (const child of node.children) {
    if (child.type === 'text') text += child.value ?? '';
    else if (child.type === 'element' && child.tagName === 'span' && child.children?.length === 1 && child.children[0].type === 'text') text += child.children[0].value ?? '';
    else return null;
  }
  return text;
};

/** An id standing alone, in a block of its own: placed when it is of this deployment, else a preview card. */
function Embed({ id, embedIn, at }: { id: string; embedIn: string | null; at: number }) {
  if (embedIn && backendOf(id) === backendOf(embedIn) && id !== embedIn) {
    return (
      <div className="stacks-embed" data-embeds={id}>
        <EntityView entityId={id} view={DocumentEmbed} fallback="default" context={[embedIn]} slot={`embed@${at}`} inline />
      </div>
    );
  }
  if (embedIn && backendOf(id) !== backendOf(embedIn)) return <PreviewCard entityId={id} className="my-3" />;
  return <Link to={entityPath(id)}>{id}</Link>;
}

/** The `p` renderer for a document's Markdown. `embedIn` is the document's id, or null where embeds show as links. */
export function paragraph(embedIn: string | null) {
  return function Paragraph({ node, children, ...props }: ParagraphProps) {
    const text = textOf(children) ?? plainText(node);
    const named = text ? embeddedId(text) : null;
    if (!named) return <p {...props}>{children}</p>;
    const embed = <Embed id={named.id} embedIn={embedIn} at={node?.position?.start?.offset ?? 0} />;
    return embedIn && named.id !== embedIn ? embed : <p {...props}>{embed}</p>;
  };
}

/**
 * The `a` renderer for a document's Markdown, with `REMARK_PLUGINS` and `urlTransform`: a bare id alone on its
 * line embeds as a paragraph of it would, and one inside a sentence is a chip; a named link to an entity opens
 * it where the host decides; other links stay links.
 */
export function link(embedIn: string | null) {
  return function EntityLink({ node, children, href, ...props }: LinkProps) {
    const preview = (props as Record<string, unknown>)[ENTITY_PREVIEW_ATTRIBUTE];
    const id = href?.startsWith('gc://') ? findEntityId(href) : null;
    if (!id) return <a href={href} {...props}>{children}</a>;
    if (!preview) return <OpenLink to={entityPath(id)}>{children}</OpenLink>;
    if (preview === 'card') return <Embed id={id} embedIn={embedIn} at={node?.position?.start?.offset ?? 0} />;
    return <PreviewCard entityId={id} display="chip" />;
  };
}
