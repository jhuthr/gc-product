// Views and pages of the Diagrams app (docs/DIAGRAMS_TDD.md). Every `defineView` export is registered under its name.
import { definePage } from '@graphcore/react-kernel';

import { RenderPage } from './RenderPage';

export { DiagramView } from './DiagramView';
export { HomeView } from './HomeView';
export { MermaidDiagram } from './MermaidDiagram';

export const pages = [definePage({ path: '/diagrams/render', component: RenderPage })];
