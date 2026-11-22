// Views and public pages of the workspace app. `graphcore startapp`
// already added the app to your project's generated/installedApps manifest,
// so everything this module exports is picked up with nothing more to wire.
//
// Views render entities for a signed-in user; every `defineView` export is
// registered under its name:
//
//     import { defineView } from '@graphcore/react-kernel';
//     import { Board } from './Board';
//
//     export const BoardView = defineView('workspace.board_view', Board, {
//       defaultFor: ['workspace.Board'],
//     });
//
// Pass `entry: true` to list a view as an entry point (`registry.entryPoints()`).
//
// Pages are plain components at web paths, public and outside GraphCore:
//
//     import { definePage } from '@graphcore/react-kernel';
//
//     export const pages = [definePage({ path: '/about', component: About })];
//
// See `graphcore docs distro/frontend`.

export {};
