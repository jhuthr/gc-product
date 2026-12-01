from graphcore.public.routes import Catalog


def configure(routes):
    routes.add('/tracks', 'tracks.home', catalog=Catalog(
        label='Tracks',
        description='Track work in projects and decide on artifacts',
    ))
    routes.add('/tracks/inbox', 'tracks.inbox')
