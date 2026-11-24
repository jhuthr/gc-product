from graphcore.public.routes import Catalog


def configure(routes):
    routes.add('/stacks', 'stacks.home', catalog=Catalog(
        label='Stacks', description='Documents in folders, shared with a team and discussed in comments',
    ))
