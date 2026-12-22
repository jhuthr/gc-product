// Views of Stacks that other views ask for by name. No components here, so any app can import it.
import { viewRef } from '@graphcore/react-kernel';

/** A document as it reads inside another: its title and body, with ids in it as links, so embeds never nest. */
export const DocumentEmbed = viewRef('stacks.document_embed', ['stacks.Document']);
