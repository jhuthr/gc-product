# generated/

`graphcore frontend prepare` writes `strategies.ts` here — an
`export const WorkspaceStrategies = { ... }` object with one
typed method per strategy declared in `workspace/backend/strategies/`.
Call it the same way you'd call the framework's `StrategyRequests`
(`WorkspaceStrategies.someStrategy(targetEntityId, params)`) —
it's a separate object so an app strategy can never shadow a base method (or
another app's) on a shared namespace. Only strategies defined under
`workspace/backend/` are included; generic/base strategies stay on
`StrategyRequests` from `@graphcore/react-kernel`, unchanged.

Do not edit generated files by hand; rerun `graphcore frontend prepare`
(or `graphcore frontend up`) after changing a strategy's `param_schema`.
