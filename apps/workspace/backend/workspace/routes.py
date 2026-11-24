def configure(routes):
    # No catalog entry: the workspace is the shell, not an app inside it.
    routes.add('/workspaces', 'workspace.home')
