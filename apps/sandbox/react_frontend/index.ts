// Views of the sandbox app (docs/SANDBOX_TDD.md, Web views). Every `defineView` export is registered under its
// name: the pages by the entity type they are the default for, the windows by the routes in the backend's
// `routes.py`.
export { HomeView } from './HomeView';
export { RunView } from './RunView';
export { SandboxView } from './SandboxView';
export { AgentsView } from './windows/AgentsView';
export { BrowserView } from './windows/BrowserView';
export { CommandsView } from './windows/CommandsView';
export { EnterView } from './windows/EnterView';
export { EditorView, PreviewView } from './windows/FrameViews';
export { TerminalView } from './windows/TerminalView';
