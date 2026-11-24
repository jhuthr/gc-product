// Views and public pages of the stacks app. `graphcore startapp`
// already added the app to your project's generated/installedApps manifest,
// so everything this module exports is picked up with nothing more to wire.
//
// Views render entities for a signed-in user; every `defineView` export is
// registered under its name:
//
//     import { createElement } from 'react';
//     import { SkeletonCard, defineView } from '@graphcore/react-kernel';
//     import { Board } from './Board';
//
//     export const BoardView = defineView('stacks.board_view', Board, {
//       defaultFor: ['stacks.Board'],
//       fallback: createElement(SkeletonCard, { lines: 4 }), // no JSX in a .ts file
//     });
//
// Pass `entry: true` to list a view as an entry point (`registry.entryPoints()`).
//
// A view appears whole: hooks given `suspend: true` wait for their data, and
// the view's `fallback` (a skeleton in its shape, else a spinner) shows until
// they all have it:
//
//     const board = useEntity(entityId, { suspend: true });
//     const { ids } = useEntityQuery({ typeIds: ['stacks.Card'], parentId: entityId, suspend: true });
//
// A view at a route is the whole page and draws the app's own header: its
// name, its navigation, and `UserMenu` (the user, Admin, logout). A link that
// leaves the view is an `OpenLink`, so whoever hosts the view decides where
// it opens:
//
//     import { OpenLink, UserMenu, entityPath } from '@graphcore/react-kernel';
//
//     <header className="flex items-center gap-3 border-b px-4 py-2">
//       <h1 className="font-semibold">stacks</h1>
//       <span className="flex-1" />
//       <UserMenu />
//     </header>
//     <OpenLink to={entityPath(board.entity_id)}>{board.name}</OpenLink>
//
// Pages are plain components at web paths, public and outside GraphCore:
//
//     import { definePage } from '@graphcore/react-kernel';
//
//     export const pages = [definePage({ path: '/about', component: About })];
//
// See `graphcore docs distro/frontend`.

export {};
