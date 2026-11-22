from graphcore.public.routes import Catalog


def configure(routes):
    routes.add('/notes', 'notes.home', catalog=Catalog(label='Notes'))
