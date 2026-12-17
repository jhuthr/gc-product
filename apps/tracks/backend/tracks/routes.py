from graphcore.public.routes import Catalog


def configure(routes):
    routes.add('/tracks', 'tracks.home', catalog=Catalog(
        label='Tracks',
        description='Plan work for people and agents: what is now, next and later, and how far along it is',
    ))
