from graphcore.public.routes import Catalog


def configure(routes):
    routes.add('/sandbox', 'sandbox.home', catalog=Catalog(
        label='Sandboxes', description='Linux machines with Docker for people and agents',
    ))
    routes.add('/sandbox/enter', 'sandbox.enter')
    routes.add('/sandbox/{entity}/terminal', 'sandbox.terminal')
    routes.add('/sandbox/{entity}/browser', 'sandbox.browser')
    routes.add('/sandbox/{entity}/editor', 'sandbox.editor')
    routes.add('/sandbox/{entity}/coding-agents', 'sandbox.coding_agents')
    routes.add('/sandbox/{entity}/commands', 'sandbox.commands')
    routes.add('/sandbox/{entity}/preview', 'sandbox.preview')
