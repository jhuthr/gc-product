/**
 * Embedding by id (DIAGRAMS_TDD.md, Embedding in Stacks): a paragraph that is
 * only an entity id, or its /e/ address, shows that entity's default view.
 * The document passes itself as the placement's context, which is how any
 * embedded view knows it is embedded. An id inside a sentence, an id of
 * another deployment, and an id inside an embed stay links.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { EntityView, entityPath } from '@graphcore/react-kernel';

const ID = /^\s*(?:gc:\/\/|\/e\/)([a-z0-9]+)\/([a-z0-9]+)\s*$/;

/** The entity id a paragraph's text names on its own, with its backend. */
export function embeddedId(text: string): { id: string; backend: string } | null {
  const found = ID.exec(text);
  return found ? { id: `gc://${found[1]}/${found[2]}`, backend: found[1] } : null;
}

export const backendOf = (entityId: string): string => entityId.replace(/^gc:\/\//, '').split('/')[0];

const textOf = (children: ReactNode): string | null =>
  typeof children === 'string' ? children
    : Array.isArray(children) && children.length === 1 && typeof children[0] === 'string' ? children[0] : null;

type Hast = { type: string; tagName?: string; value?: string; children?: Hast[] };
type ParagraphProps = { node?: Hast & { position?: { start?: { offset?: number } } }; children?: ReactNode } & React.HTMLAttributes<HTMLParagraphElement>;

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

/** The `p` renderer for a document's Markdown. `embedIn` is the document's id, or null where embeds show as links. */
export function paragraph(embedIn: string | null) {
  return function Paragraph({ node, children, ...props }: ParagraphProps) {
    const text = textOf(children) ?? plainText(node);
    const named = text ? embeddedId(text) : null;
    if (!named) return <p {...props}>{children}</p>;
    if (embedIn && named.backend === backendOf(embedIn) && named.id !== embedIn) {
      return (
        <div className="stacks-embed" data-embeds={named.id}>
          <EntityView entityId={named.id} context={[embedIn]} slot={`embed@${node?.position?.start?.offset ?? 0}`} inline />
        </div>
      );
    }
    return <p {...props}><Link to={entityPath(named.id)}>{named.id}</Link></p>;
  };
}
